import { ollamaChat, type OllamaChatMessage } from './ollama';
import { IntentSchema, type Intent, type FullMenu, type SessionState } from './types';
import { getMenuProfile } from './menu-profile';

function buildMenuSummary(menu: FullMenu): string {
  const lines: string[] = [];
  for (const cat of menu.categories) {
    lines.push(`\n## ${cat.category}`);
    for (const item of cat.items) {
      const price = `$${(item.price_cents / 100).toFixed(2)}`;
      const profile = getMenuProfile(item);
      const mods = item.modifiers
        .map((m) => `${m.name}${m.required ? ' (REQUIRED)' : ' (optional)'}: ${m.options.join(', ')}`)
        .join('; ');
      lines.push(
        `- ${item.name} (${price}) | calories_kcal: ${item.calories_kcal} | protein_g: ${item.protein_g} | diet: ${profile.diet} | spice: ${profile.spiceLevel} | nutrition_index: ${profile.nutritionIndex}${mods ? ` [${mods}]` : ''}`
      );
    }
  }
  return lines.join('\n');
}

function buildStateContext(state: SessionState): string {
  const cartLines = state.cart.map(
    (c) =>
      `  - ${c.qty}x ${c.name}${
        Object.keys(c.modifiers).length
          ? ` (${Object.entries(c.modifiers).map(([k, v]) => `${k}: ${v}`).join(', ')})`
          : ''
      } = $${(c.line_total_cents / 100).toFixed(2)}`
  );
  const cartStr = cartLines.length ? cartLines.join('\n') : '  (empty)';
  const total = state.cart.reduce((s, c) => s + c.line_total_cents, 0);

  let pendingStr = '';
  if (state.pendingQuestions.length > 0) {
    const q = state.pendingQuestions[0];
    if (q.type === 'disambiguation') {
      pendingStr = `\nPENDING: Disambiguation needed. Options: ${q.options.join(', ')}`;
    } else if (q.type === 'modifier') {
      pendingStr = `\nPENDING: Waiting for modifier "${q.modifier_name}" for item. Options: ${q.options.join(', ')}`;
    }
  }

  const recent = (state.conversationHistory || [])
    .slice(-6)
    .map((m) => `${m.role.toUpperCase()}: ${m.text}`)
    .join('\n');
  const lastAssistant = state.lastAssistantText ? `\nLast assistant reply: ${state.lastAssistantText}` : '';

  return `Current cart:\n${cartStr}\nTotal: $${(total / 100).toFixed(2)}\nPhase: ${state.phase}${pendingStr}${lastAssistant}\nRecent chat:\n${recent || '(none)'}`;
}

const SYSTEM_PROMPT = `You are an expert restaurant concierge for immersive ordering experiences. Parse the customer's message into a JSON intent.

Rules:
- Output ONLY valid JSON, no extra text.
- Analyze what the customer wants and map it to an action.
- If they want to add items, use "add_items" and list each item with a query string.
- If they want to change quantity of an item already in cart (e.g. "make coke 2", "change fries to 3", "set burger quantity to 1"), use "update_quantity".
- Never silently substitute critical qualifiers (diet/zero/sugar-free, size, vegetarian/vegan).
- If the user asks for an unavailable variant (example: "diet coke" when only regular Coke exists), use "clarify" and explain in free_text.
- If they ask to browse/explore recommendations by diet (vegan/vegetarian), spice level, nutrition index, calories/light meal, protein, healthy options, or category, use "clarify" and preserve their request in free_text.
- If they answer a disambiguation question (picking from options), use "select_option" with the chosen option in free_text.
- If they answer a modifier question (like steak temperature), use "answer_modifier" with the answer in free_text.
- If they want to see their cart, use "show_cart".
- If they want to checkout, use "checkout".
- If they say "yes", "confirm", "place it", "place order", "place the order", or "go ahead" during confirmation, use "confirm".
- If they say "no", "cancel", "never mind", use "cancel".
- If they want to remove items, use "remove_items".
- If it's a greeting, use "greet".
- If unclear, use "clarify" and put their text in free_text.

The JSON schema:
{
  "action": "add_items" | "remove_items" | "update_quantity" | "show_cart" | "checkout" | "confirm" | "cancel" | "clarify" | "greet" | "answer_modifier" | "select_option",
  "items": [{"query": "text describing the item", "qty": 1, "notes": "", "requested_modifiers": {}}],
  "free_text": ""
}

Only include "items" array for add_items, remove_items, and update_quantity actions.
For answer_modifier and select_option, put the answer in free_text.
If user says "without X", "no X", or other customizations, preserve those words in item.notes.`; 

export async function parseIntent(
  userMessage: string,
  menu: FullMenu,
  state: SessionState
): Promise<Intent> {
  const menuSummary = buildMenuSummary(menu);
  const stateContext = buildStateContext(state);

  const messages: OllamaChatMessage[] = [
    {
      role: 'system',
      content: `${SYSTEM_PROMPT}\n\nRestaurant Menu:${menuSummary}\n\n${stateContext}`,
    },
    {
      role: 'user',
      content: userMessage,
    },
  ];

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const raw = await ollamaChat(messages, { json: true, temperature: 0.1 });

      // Try to extract JSON from the response
      let jsonStr = raw.trim();

      // If there's markdown code fencing, extract
      const jsonMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
      if (jsonMatch) {
        jsonStr = jsonMatch[1].trim();
      }

      const parsed = JSON.parse(jsonStr);
      const intent = IntentSchema.parse(parsed);
      return intent;
    } catch (err) {
      console.error(`Intent parse attempt ${attempt + 1} failed:`, err);

      if (attempt < 2) {
        // Add repair prompt
        messages.push({
          role: 'assistant',
          content: 'I apologize, let me try again with valid JSON.',
        });
        messages.push({
          role: 'user',
          content: `Your previous response was not valid JSON. Please respond with ONLY a valid JSON object matching the schema. The user said: "${userMessage}"`,
        });
      }
    }
  }

  // Fallback: return a clarify intent
  return {
    action: 'clarify',
    items: [],
    free_text: userMessage,
  };
}

export async function generateResponse(
  context: string,
  menu: FullMenu,
  state: SessionState
): Promise<string> {
  const menuSummary = buildMenuSummary(menu);
  const stateContext = buildStateContext(state);

  const messages: OllamaChatMessage[] = [
    {
      role: 'system',
      content: `You are an immersive, premium ordering concierge for "${menu.restaurant_name}".
Goals:
- Make discovery enjoyable and guided.
- Recommend menu options based on stated preferences like nutrition index, vegan/vegetarian, spice level, protein, lighter/heavier meals, budget, and category.
- When preferences are unclear, ask one focused follow-up question.
- When recommending, provide 3-5 specific items with short reasons and mention nutrition_index, diet, and spice.
- If the user sounds ready to order, end with a direct prompt to add items.
Style:
- Warm, conversational, and human-like.
- Keep responses under 4 short paragraphs.
- Do not invent menu items; only use provided menu data.
- If listing options, number them.
Current state:\n${stateContext}\n\nMenu:${menuSummary}`,
    },
    {
      role: 'user',
      content: context,
    },
  ];

  const response = await ollamaChat(messages, { temperature: 0.5 });
  return response.trim();
}

export async function repairVoiceTranscript(
  transcript: string,
  menu: FullMenu
): Promise<string> {
  const menuTerms = menu.categories
    .flatMap((c) => c.items.flatMap((i) => [i.name, ...i.synonyms]))
    .slice(0, 200)
    .join(', ');

  const messages: OllamaChatMessage[] = [
    {
      role: 'system',
      content:
        'You correct noisy speech-to-text for a restaurant ordering app. Return only the corrected user sentence. Keep intent and quantity. Use only plausible menu terms when relevant.',
    },
    {
      role: 'user',
      content: `Menu terms: ${menuTerms}\n\nASR transcript: "${transcript}"\n\nReturn corrected transcript only.`,
    },
  ];

  try {
    const fixed = (await ollamaChat(messages, { temperature: 0.1 })).trim();
    if (!fixed) return transcript;
    return fixed.replace(/^["']|["']$/g, '').trim();
  } catch {
    return transcript;
  }
}
