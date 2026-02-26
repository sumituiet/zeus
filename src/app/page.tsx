'use client';

import { useState, useEffect, useRef, useMemo } from 'react';
import type { CartItem, ChatResponse, FullMenu, MenuItemFull } from '@/lib/types';
import { getMenuProfile, type DietType, type SpiceLevel } from '@/lib/menu-profile';

interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  options?: string[];
}

type NutritionBand = 'all' | 'light' | 'balanced' | 'hearty';
type DietFilter = 'all' | DietType;
type SpiceFilter = 'all' | SpiceLevel;

interface MenuViewItem {
  item: MenuItemFull;
  profile: ReturnType<typeof getMenuProfile>;
}

export default function HomePage() {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [recording, setRecording] = useState(false);
  const [phase, setPhase] = useState<string>('ordering');
  const [menu, setMenu] = useState<FullMenu | null>(null);
  const [menuLoading, setMenuLoading] = useState(true);
  const [menuSearch, setMenuSearch] = useState('');
  const [dietFilter, setDietFilter] = useState<DietFilter>('all');
  const [spiceFilter, setSpiceFilter] = useState<SpiceFilter>('all');
  const [nutritionBand, setNutritionBand] = useState<NutritionBand>('all');

  const chatEndRef = useRef<HTMLDivElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const vadCheckIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    initSession();
  }, []);

  const groupedMenu = useMemo(() => {
    if (!menu) return [];
    const q = menuSearch.trim().toLowerCase();

    return menu.categories
      .map((cat) => {
        const items: MenuViewItem[] = cat.items
          .map((item) => ({ item, profile: getMenuProfile(item) }))
          .filter(({ item, profile }) => {
            if (dietFilter !== 'all' && profile.diet !== dietFilter) return false;
            if (spiceFilter !== 'all' && profile.spiceLevel !== spiceFilter) return false;

            if (nutritionBand !== 'all') {
              if (nutritionBand === 'light' && profile.nutritionIndex < 70) return false;
              if (nutritionBand === 'balanced' && (profile.nutritionIndex < 45 || profile.nutritionIndex >= 70)) return false;
              if (nutritionBand === 'hearty' && profile.nutritionIndex >= 45) return false;
            }

            if (!q) return true;
            const haystack = `${item.name} ${item.description} ${item.synonyms.join(' ')}`.toLowerCase();
            return haystack.includes(q);
          });
        return { category: cat.category, items };
      })
      .filter((cat) => cat.items.length > 0);
  }, [menu, menuSearch, dietFilter, spiceFilter, nutritionBand]);

  async function loadMenu(restaurantId: string) {
    setMenuLoading(true);
    try {
      const res = await fetch(`/api/menu/${restaurantId}`);
      if (!res.ok) throw new Error(`Menu request failed with ${res.status}`);
      const data = (await res.json()) as FullMenu;
      setMenu(data);
    } catch (err) {
      console.error('Menu fetch error:', err);
      setMenu(null);
    } finally {
      setMenuLoading(false);
    }
  }

  async function initSession() {
    try {
      const res = await fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ restaurant_id: 'demo' }),
      });
      const data = await res.json();
      setSessionId(data.session_id);
      if (data.state?.cart) setCart(data.state.cart);
      if (data.state?.phase) setPhase(data.state.phase);

      await loadMenu(data.restaurant_id || 'demo');

      setMessages([
        {
          role: 'assistant',
          text: 'Welcome to Zeus Grill House! I can help you place an order. You can also explore menu filters on the left.',
        },
      ]);
    } catch (err) {
      console.error('Session init error:', err);
      setMessages([
        {
          role: 'assistant',
          text: 'Failed to connect to the server. Please make sure the services are running and refresh the page.',
        },
      ]);
    }
  }

  async function sendMessage(text: string, channel: 'text' | 'voice' = 'text', audioBase64?: string, mimeType?: string) {
    if (!sessionId) return;
    if (!text && !audioBase64) return;

    if (text) {
      setMessages((prev) => [...prev, { role: 'user', text }]);
    }

    setLoading(true);
    setInput('');

    try {
      const body: Record<string, unknown> = {
        session_id: sessionId,
        channel,
      };

      if (channel === 'text') {
        body.message = text;
      } else {
        body.audioBase64 = audioBase64;
        body.mimeType = mimeType;
      }

      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      const data: ChatResponse = await res.json();

      if (channel === 'voice' && data.transcript) {
        setMessages((prev) => [...prev, { role: 'user', text: data.transcript! }]);
      }

      setMessages((prev) => [...prev, { role: 'assistant', text: data.assistantText, options: data.options }]);

      if (data.cart) setCart(data.cart);
      if (data.state?.phase) setPhase(data.state.phase);

      if (data.ttsAudioBase64 && data.ttsMimeType) {
        playTtsAudio(data.ttsAudioBase64, data.ttsMimeType);
      }
    } catch (err) {
      console.error('Chat error:', err);
      setMessages((prev) => [...prev, { role: 'assistant', text: 'Sorry, something went wrong. Please try again.' }]);
    } finally {
      setLoading(false);
    }
  }

  function playTtsAudio(base64: string, mimeType: string) {
    if (ttsAudioRef.current) {
      ttsAudioRef.current.pause();
      ttsAudioRef.current = null;
    }
    const audio = new Audio(`data:${mimeType};base64,${base64}`);
    ttsAudioRef.current = audio;
    audio.play().catch(console.error);
  }

  function bargeIn() {
    if (ttsAudioRef.current) {
      ttsAudioRef.current.pause();
      ttsAudioRef.current.currentTime = 0;
      ttsAudioRef.current = null;
    }
  }

  async function startRecording() {
    bargeIn();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const audioContext = new AudioContext();
      audioContextRef.current = audioContext;
      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      analyserRef.current = analyser;

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
      const mediaRecorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = mediaRecorder;
      audioChunksRef.current = [];

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };

      mediaRecorder.onstop = async () => {
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        const reader = new FileReader();
        reader.onloadend = () => {
          const base64 = (reader.result as string).split(',')[1];
          sendMessage('', 'voice', base64, mimeType);
        };
        reader.readAsDataURL(blob);
        stream.getTracks().forEach((t) => t.stop());
        audioContext.close();
      };

      mediaRecorder.start(250);
      setRecording(true);
      startVad(analyser);
    } catch (err) {
      console.error('Mic access error:', err);
      setMessages((prev) => [...prev, { role: 'assistant', text: 'Microphone access denied. Please allow microphone access and try again.' }]);
    }
  }

  function startVad(analyser: AnalyserNode) {
    const bufferLength = analyser.fftSize;
    const dataArray = new Float32Array(bufferLength);
    let speechDetected = false;

    vadCheckIntervalRef.current = setInterval(() => {
      analyser.getFloatTimeDomainData(dataArray);
      let sum = 0;
      for (let i = 0; i < bufferLength; i++) sum += dataArray[i] * dataArray[i];
      const rms = Math.sqrt(sum / bufferLength);

      const SPEECH_THRESHOLD = 0.015;
      const SILENCE_DURATION = 1200;

      if (rms > SPEECH_THRESHOLD) {
        speechDetected = true;
        if (silenceTimerRef.current) {
          clearTimeout(silenceTimerRef.current);
          silenceTimerRef.current = null;
        }
      } else if (speechDetected && !silenceTimerRef.current) {
        silenceTimerRef.current = setTimeout(() => stopRecording(), SILENCE_DURATION);
      }
    }, 100);
  }

  function stopRecording() {
    if (vadCheckIntervalRef.current) {
      clearInterval(vadCheckIntervalRef.current);
      vadCheckIntervalRef.current = null;
    }
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setRecording(false);
  }

  function toggleRecording() {
    if (recording) stopRecording();
    else startRecording();
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (input.trim()) sendMessage(input.trim());
    }
  }

  function handleOptionClick(option: string) {
    const normalized = option.trim().toLowerCase();
    if (normalized === 'place order') {
      sendMessage('yes, place the order');
      return;
    }
    if (normalized === 'cancel') {
      sendMessage('cancel');
      return;
    }
    if (normalized === 'show cart') {
      sendMessage('show cart');
      return;
    }
    if (normalized === 'checkout') {
      sendMessage('checkout');
      return;
    }
    sendMessage(option);
  }

  function handleQuickExplore(prompt: string) {
    sendMessage(prompt);
  }

  async function editCartItem(index: number, type: 'increment' | 'decrement' | 'remove') {
    if (!sessionId) return;
    setLoading(true);
    try {
      const res = await fetch('/api/cart/edit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId, index, type }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Cart edit failed');
      if (data.cart) setCart(data.cart);
      if (data.state?.phase) setPhase(data.state.phase);
      setMessages((prev) => [...prev, { role: 'assistant', text: data.assistantText || 'Cart updated.' }]);
    } catch (err) {
      console.error('Cart edit error:', err);
      setMessages((prev) => [...prev, { role: 'assistant', text: 'Could not update cart. Please try again.' }]);
    } finally {
      setLoading(false);
    }
  }

  function handleReset() {
    setCart([]);
    setMessages([{ role: 'assistant', text: 'Order reset! What would you like to order?' }]);
    setPhase('ordering');
    initSession();
  }

  const total = cart.reduce((sum, c) => sum + c.line_total_cents, 0);

  return (
    <div className="flex h-screen">
      <aside className="hidden lg:flex w-80 border-r flex-col" style={{ borderColor: 'var(--border)', background: 'var(--bg-secondary)' }}>
        <div className="px-4 py-4 border-b" style={{ borderColor: 'var(--border)' }}>
          <h2 className="text-lg font-semibold">Menu Explorer</h2>
          <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>
            Browse by nutrition index, diet, spice, and keywords.
          </p>
        </div>

        <div className="p-3 border-b space-y-2" style={{ borderColor: 'var(--border)' }}>
          <input
            type="text"
            value={menuSearch}
            onChange={(e) => setMenuSearch(e.target.value)}
            placeholder="Search menu..."
            className="w-full px-3 py-2 rounded border text-sm"
            style={{ background: 'var(--bg-tertiary)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
          />
          <div className="grid grid-cols-1 gap-2">
            <select
              value={dietFilter}
              onChange={(e) => setDietFilter(e.target.value as DietFilter)}
              className="px-3 py-2 rounded border text-sm"
              style={{ background: 'var(--bg-tertiary)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            >
              <option value="all">All Diets</option>
              <option value="vegan">Vegan</option>
              <option value="vegetarian">Vegetarian</option>
              <option value="contains-meat">Contains Meat</option>
            </select>
            <select
              value={spiceFilter}
              onChange={(e) => setSpiceFilter(e.target.value as SpiceFilter)}
              className="px-3 py-2 rounded border text-sm"
              style={{ background: 'var(--bg-tertiary)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            >
              <option value="all">All Spice Levels</option>
              <option value="none">No Spice</option>
              <option value="mild">Mild</option>
              <option value="medium">Medium</option>
              <option value="hot">Hot</option>
            </select>
            <select
              value={nutritionBand}
              onChange={(e) => setNutritionBand(e.target.value as NutritionBand)}
              className="px-3 py-2 rounded border text-sm"
              style={{ background: 'var(--bg-tertiary)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            >
              <option value="all">All Nutrition Bands</option>
              <option value="light">Light (70-95)</option>
              <option value="balanced">Balanced (45-69)</option>
              <option value="hearty">Hearty (5-44)</option>
            </select>
          </div>
          <div className="flex flex-wrap gap-2 pt-1">
            <button className="option-btn" onClick={() => handleQuickExplore('Show me your top 5 vegan options by nutrition index.')} disabled={loading}>
              Vegan Picks
            </button>
            <button className="option-btn" onClick={() => handleQuickExplore('Recommend 5 spicy dishes and explain spice level.')} disabled={loading}>
              Spicy Picks
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-4">
          {menuLoading && <p style={{ color: 'var(--text-secondary)' }}>Loading menu...</p>}
          {!menuLoading && groupedMenu.length === 0 && (
            <p style={{ color: 'var(--text-secondary)' }}>No items match these filters.</p>
          )}
          {groupedMenu.map((cat) => (
            <section key={cat.category}>
              <h3 className="text-sm font-semibold mb-2" style={{ color: 'var(--accent)' }}>{cat.category}</h3>
              <div className="space-y-2">
                {cat.items.map(({ item, profile }) => (
                  <div key={item.id} className="rounded border p-3" style={{ borderColor: 'var(--border)', background: 'var(--bg-tertiary)' }}>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold">{item.name}</div>
                        <div className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>{item.description}</div>
                      </div>
                      <div className="text-sm font-semibold" style={{ color: 'var(--accent)' }}>
                        ${(item.price_cents / 100).toFixed(2)}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1 mt-2">
                      <span className="text-[11px] px-2 py-1 rounded-full border" style={{ borderColor: 'var(--border)' }}>{profile.diet}</span>
                      <span className="text-[11px] px-2 py-1 rounded-full border" style={{ borderColor: 'var(--border)' }}>spice: {profile.spiceLevel}</span>
                      <span className="text-[11px] px-2 py-1 rounded-full border" style={{ borderColor: 'var(--border)' }}>nutrition: {profile.nutritionIndex}</span>
                      <span className="text-[11px] px-2 py-1 rounded-full border" style={{ borderColor: 'var(--border)' }}>{item.calories_kcal} kcal</span>
                      <span className="text-[11px] px-2 py-1 rounded-full border" style={{ borderColor: 'var(--border)' }}>{item.protein_g}g protein</span>
                    </div>
                    <button
                      onClick={() => sendMessage(`add 1 ${item.name}`)}
                      disabled={loading}
                      className="mt-2 w-full py-1.5 rounded text-xs font-medium"
                      style={{ background: 'var(--accent)', color: '#000' }}
                    >
                      Add 1
                    </button>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </aside>

      <div className="flex flex-col flex-1 min-w-0">
        <header className="flex items-center justify-between px-6 py-4 border-b" style={{ borderColor: 'var(--border)', background: 'var(--bg-secondary)' }}>
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full flex items-center justify-center text-xl font-bold" style={{ background: 'var(--accent)', color: '#000' }}>Z</div>
            <div>
              <h1 className="text-lg font-semibold">Zeus Grill House</h1>
              <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>AI Ordering Assistant</span>
            </div>
          </div>
          <button onClick={handleReset} className="text-sm px-3 py-1 rounded border" style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
            Reset
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {messages.map((msg, i) => (
            <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div>
                <div className={msg.role === 'user' ? 'bubble-user' : 'bubble-assistant'}>{msg.text}</div>
                {msg.options && msg.options.length > 0 && (
                  <div className="flex flex-wrap gap-2 mt-2">
                    {msg.options.map((opt, j) => (
                      <button key={j} className="option-btn" onClick={() => handleOptionClick(opt)} disabled={loading}>
                        {opt}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
          {loading && (
            <div className="flex justify-start">
              <div className="bubble-assistant">
                <span className="loading-dots">Thinking</span>
              </div>
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        <div className="p-4 border-t" style={{ borderColor: 'var(--border)', background: 'var(--bg-secondary)' }}>
          <div className="flex items-center gap-3">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Type your order..."
              disabled={loading}
              className="flex-1 px-4 py-3 rounded-full border outline-none text-sm"
              style={{ background: 'var(--bg-tertiary)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
            />
            <button
              onClick={() => { if (input.trim()) sendMessage(input.trim()); }}
              disabled={loading || !input.trim()}
              className="px-4 py-3 rounded-full text-sm font-medium transition-colors"
              style={{
                background: input.trim() ? 'var(--accent)' : 'var(--bg-tertiary)',
                color: input.trim() ? '#000' : 'var(--text-secondary)',
                cursor: input.trim() ? 'pointer' : 'default',
              }}
            >
              Send
            </button>
            <button onClick={toggleRecording} disabled={loading} className={`mic-btn ${recording ? 'recording' : ''}`} title={recording ? 'Stop recording' : 'Start recording'}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                <line x1="12" y1="19" x2="12" y2="23" />
                <line x1="8" y1="23" x2="16" y2="23" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      <aside className="hidden xl:flex w-80 border-l flex-col" style={{ borderColor: 'var(--border)', background: 'var(--bg-secondary)' }}>
        <div className="px-4 py-4 border-b" style={{ borderColor: 'var(--border)' }}>
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="9" cy="21" r="1" /><circle cx="20" cy="21" r="1" />
              <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
            </svg>
            Your Order
          </h2>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {cart.length === 0 ? (
            <p className="text-center py-8" style={{ color: 'var(--text-secondary)' }}>
              Your cart is empty.<br />Start ordering!
            </p>
          ) : (
            <div className="space-y-1">
              {cart.map((item, i) => (
                <div key={i} className="cart-item">
                  <div className="flex-1">
                    <div className="font-medium text-sm">{item.qty}x {item.name}</div>
                    {Object.keys(item.modifiers).length > 0 && (
                      <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                        {Object.entries(item.modifiers).map(([k, v]) => `${k}: ${v}`).join(', ')}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      className="px-2 py-1 rounded border text-xs"
                      style={{ borderColor: 'var(--border)' }}
                      onClick={() => editCartItem(i, 'decrement')}
                      disabled={loading}
                    >
                      -
                    </button>
                    <button
                      className="px-2 py-1 rounded border text-xs"
                      style={{ borderColor: 'var(--border)' }}
                      onClick={() => editCartItem(i, 'increment')}
                      disabled={loading}
                    >
                      +
                    </button>
                    <button
                      className="px-2 py-1 rounded border text-xs"
                      style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
                      onClick={() => editCartItem(i, 'remove')}
                      disabled={loading}
                    >
                      Remove
                    </button>
                    <div className="text-sm font-medium" style={{ color: 'var(--accent)' }}>${(item.line_total_cents / 100).toFixed(2)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="border-t p-4 space-y-3" style={{ borderColor: 'var(--border)' }}>
          <div className="flex justify-between items-center">
            <span className="font-semibold">Total</span>
            <span className="text-xl font-bold" style={{ color: 'var(--accent)' }}>${(total / 100).toFixed(2)}</span>
          </div>
          {cart.length > 0 && phase !== 'confirming' && (
            <button onClick={() => sendMessage('checkout')} disabled={loading} className="w-full py-3 rounded-lg font-medium text-sm transition-colors" style={{ background: 'var(--accent)', color: '#000' }}>
              Checkout
            </button>
          )}
          {phase === 'confirming' && (
            <div className="flex gap-2">
              <button onClick={() => sendMessage('yes, place the order')} disabled={loading} className="flex-1 py-3 rounded-lg font-medium text-sm" style={{ background: 'var(--success)', color: '#fff' }}>
                Place Order
              </button>
              <button onClick={() => sendMessage('cancel')} disabled={loading} className="flex-1 py-3 rounded-lg font-medium text-sm" style={{ background: 'var(--danger)', color: '#fff' }}>
                Cancel
              </button>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
