import { createAgent, tool } from 'langchain';
import { ChatOllama } from '@langchain/ollama';
import { z } from 'zod';
import { IntentSchema, type FullMenu, type Intent, type SessionState } from './types';

const OLLAMA_HOST = process.env.OLLAMA_HOST || 'http://ollama:11434';
const LLM_MODEL = process.env.LLM_MODEL || 'phi4-mini';
const USE_LANGGRAPH = (process.env.USE_LANGGRAPH || 'true').toLowerCase() !== 'false';

const intentTool = tool(
  async (payload) => JSON.stringify(payload),
  {
    name: 'set_intent',
    description:
      'Set the final intent for restaurant ordering. Use exactly once per user message.',
    schema: z.object({
      action: z.enum([
        'add_items',
        'remove_items',
        'update_quantity',
        'show_cart',
        'checkout',
        'confirm',
        'cancel',
        'clarify',
        'greet',
        'answer_modifier',
        'select_option',
      ]),
      items: z
        .array(
          z.object({
            query: z.string(),
            qty: z.number().int().min(1).default(1),
            notes: z.string().default(''),
            requested_modifiers: z.record(z.string(), z.string()).default({}),
          })
        )
        .default([]),
      free_text: z.string().default(''),
    }),
  }
);

let _agent: ReturnType<typeof createAgent> | null = null;

function getAgent() {
  if (_agent) return _agent;

  const llm = new ChatOllama({
    model: LLM_MODEL,
    baseUrl: OLLAMA_HOST,
    temperature: 0.1,
  });

  _agent = createAgent({
    model: llm,
    tools: [intentTool],
  });
  return _agent;
}

function buildMenuSnapshot(menu: FullMenu): string {
  return menu.categories
    .map((cat) => {
      const items = cat.items
        .map((i) => {
          const mods = i.modifiers.map((m) => `${m.name}: ${m.options.join(',')}`).join('; ');
          return `- ${i.name}${mods ? ` [${mods}]` : ''}`;
        })
        .join('\n');
      return `## ${cat.category}\n${items}`;
    })
    .join('\n');
}

function buildStateSnapshot(state: SessionState): string {
  const cart = state.cart
    .map((c) => `${c.qty}x ${c.name}${Object.keys(c.modifiers).length ? ` (${JSON.stringify(c.modifiers)})` : ''}`)
    .join(', ');
  return `phase=${state.phase}; cart=${cart || 'empty'}`;
}

function extractIntentFromAgentResult(result: unknown): Intent | null {
  const r = result as { messages?: Array<{ content?: unknown; tool_calls?: Array<{ args?: unknown }> }> };
  const msgs = r.messages || [];

  for (let i = msgs.length - 1; i >= 0; i--) {
    const msg = msgs[i];

    if (msg.tool_calls && msg.tool_calls.length > 0) {
      for (let j = msg.tool_calls.length - 1; j >= 0; j--) {
        const args = msg.tool_calls[j]?.args;
        if (args && typeof args === 'object') {
          return args as Intent;
        }
      }
    }

    const content = msg.content;
    if (typeof content === 'string') {
      try {
        return JSON.parse(content) as Intent;
      } catch {}
    }
  }

  return null;
}

function normalizeIntentCandidate(candidate: unknown): unknown {
  if (!candidate) return null;
  if (Array.isArray(candidate)) {
    // Some agent/model runs return an array wrapper; use first object-like entry.
    const firstObject = candidate.find((v) => v && typeof v === 'object');
    return firstObject ?? null;
  }
  return candidate;
}

export async function parseIntentWithLangGraph(
  userMessage: string,
  menu: FullMenu,
  state: SessionState
): Promise<Intent | null> {
  if (!USE_LANGGRAPH) return null;

  const system = `You are a deterministic restaurant intent planner.
Rules:
- You MUST call the tool "set_intent" exactly once.
- Never output free-form text.
- Use update_quantity when user changes qty of items already in cart.
- Use select_option / answer_modifier when replying to pending menu questions.
- Never silently substitute diet/size variants.

Context:
${buildStateSnapshot(state)}

Menu:
${buildMenuSnapshot(menu)}`;

  try {
    const agent = getAgent();
    const result = await agent.invoke({
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userMessage },
      ],
    });

    const parsed = extractIntentFromAgentResult(result);
    const normalized = normalizeIntentCandidate(parsed);
    if (!normalized) return null;
    return IntentSchema.parse(normalized);
  } catch (err) {
    console.error('LangGraph intent parse failed:', err);
    return null;
  }
}
