import { NextRequest, NextResponse } from 'next/server';
import { getSession, updateSessionState, getFullMenu } from '@/lib/db';
import { convertToWav, transcribeAudio, synthesizeSpeech } from '@/lib/voice';
import { orchestrate, handleFailure } from '@/lib/orchestrator';
import { repairVoiceTranscript } from '@/lib/intent';
import type { SessionState, ChatRequest, ChatResponse } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 120;

// Cache menus per restaurant
const menuCache = new Map<string, ReturnType<typeof getFullMenu>>();

function getCachedMenu(restaurantId: string) {
  if (menuCache.has(restaurantId)) return menuCache.get(restaurantId);
  const menu = getFullMenu(restaurantId);
  if (menu) menuCache.set(restaurantId, menu);
  return menu;
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as ChatRequest;
    const { session_id, channel, message, audioBase64, mimeType } = body;

    if (!session_id) {
      return NextResponse.json({ error: 'session_id required' }, { status: 400 });
    }

    // Load session
    const sessionRow = getSession(session_id);
    if (!sessionRow) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    const state: SessionState = JSON.parse(sessionRow.state_json);
    if (!Array.isArray(state.conversationHistory)) state.conversationHistory = [];
    const menu = getCachedMenu(sessionRow.restaurant_id);
    if (!menu) {
      return NextResponse.json({ error: 'Menu not found' }, { status: 500 });
    }

    let userText = message || '';
    let transcript: string | undefined;

    // Handle voice input
    if (channel === 'voice' && audioBase64) {
      try {
        const audioBuffer = Buffer.from(audioBase64, 'base64');
        const wavPath = await convertToWav(audioBuffer, mimeType || 'audio/webm');
        const transcribed = await transcribeAudio(wavPath);
        const repaired = await repairVoiceTranscript(transcribed, menu);
        transcript = repaired;
        userText = repaired;
      } catch (err) {
        console.error('Voice processing error:', err);
        const failResult = handleFailure(state);
        updateSessionState(session_id, failResult.state);
        return NextResponse.json({
          assistantText: failResult.assistantText,
          cart: failResult.state.cart,
          state: failResult.state,
          options: failResult.options,
        } as ChatResponse);
      }
    }

    // Check for empty input
    if (!userText.trim()) {
      const failResult = handleFailure(state);
      updateSessionState(session_id, failResult.state);
      return NextResponse.json({
        assistantText: failResult.assistantText,
        cart: failResult.state.cart,
        state: failResult.state,
        options: failResult.options,
      } as ChatResponse);
    }

    state.conversationHistory.push({ role: 'user', text: userText.trim() });
    if (state.conversationHistory.length > 12) {
      state.conversationHistory = state.conversationHistory.slice(-12);
    }

    // Run orchestration
    const result = await orchestrate(
      userText,
      state,
      menu,
      session_id,
      sessionRow.restaurant_id
    );

    // Persist state
    result.state.lastAssistantText = result.assistantText;
    const existingHistory: SessionState['conversationHistory'] = Array.isArray(result.state.conversationHistory)
      ? result.state.conversationHistory
      : state.conversationHistory;
    result.state.conversationHistory = [
      ...existingHistory,
      { role: 'assistant' as const, text: result.assistantText },
    ].slice(-12);
    updateSessionState(session_id, result.state);

    // Generate TTS if voice channel
    let ttsAudioBase64: string | undefined;
    let ttsMimeType: string | undefined;
    if (channel === 'voice') {
      try {
        const wavBuffer = await synthesizeSpeech(result.assistantText);
        ttsAudioBase64 = wavBuffer.toString('base64');
        ttsMimeType = 'audio/wav';
      } catch (err) {
        console.error('TTS error:', err);
        // Continue without audio
      }
    }

    const response: ChatResponse = {
      transcript,
      assistantText: result.assistantText,
      cart: result.state.cart,
      state: result.state,
      ttsAudioBase64,
      ttsMimeType,
      options: result.options,
    };

    return NextResponse.json(response);
  } catch (err) {
    console.error('Chat API error:', err);
    return NextResponse.json(
      { error: 'Internal server error', details: String(err) },
      { status: 500 }
    );
  }
}
