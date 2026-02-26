import { z } from 'zod';

// ── Menu types ──────────────────────────────────────────

export interface Restaurant {
  id: string;
  name: string;
}

export interface MenuItem {
  id: string;
  restaurant_id: string;
  category: string;
  name: string;
  description: string;
  price_cents: number;
  calories_kcal: number;
  protein_g: number;
  available: boolean;
}

export interface MenuSynonym {
  id: string;
  menu_item_id: string;
  synonym: string;
}

export interface Modifier {
  id: string;
  menu_item_id: string;
  name: string;
  required: boolean;
  options_json: string; // JSON array of options
}

export interface ModifierParsed extends Omit<Modifier, 'options_json'> {
  options: string[];
}

export interface MenuItemFull extends MenuItem {
  synonyms: string[];
  modifiers: ModifierParsed[];
}

export interface MenuCategory {
  category: string;
  items: MenuItemFull[];
}

export interface FullMenu {
  restaurant_id: string;
  restaurant_name: string;
  categories: MenuCategory[];
}

// ── Cart types ──────────────────────────────────────────

export interface CartItem {
  menu_item_id: string;
  name: string;
  qty: number;
  modifiers: Record<string, string>;
  unit_price_cents: number;
  line_total_cents: number;
}

// ── Session state ───────────────────────────────────────

export type Phase =
  | 'ordering'
  | 'disambiguating'
  | 'collecting_modifiers'
  | 'confirming'
  | 'placed';

export interface PendingQuestion {
  type: 'disambiguation' | 'modifier';
  menu_item_id?: string;
  modifier_name?: string;
  options: string[];
  original_query?: string;
  qty?: number;
  requested_modifiers?: Record<string, string>;
}

export interface SessionState {
  language: string;
  cart: CartItem[];
  pendingQuestions: PendingQuestion[];
  phase: Phase;
  failureCount: number;
  lastAssistantText?: string;
  conversationHistory: Array<{
    role: 'user' | 'assistant';
    text: string;
  }>;
}

export const DEFAULT_SESSION_STATE: SessionState = {
  language: 'en',
  cart: [],
  pendingQuestions: [],
  phase: 'ordering',
  failureCount: 0,
  conversationHistory: [],
};

// ── Session DB row ──────────────────────────────────────

export interface SessionRow {
  id: string;
  restaurant_id: string;
  created_at: string;
  updated_at: string;
  state_json: string;
}

// ── Order ───────────────────────────────────────────────

export interface OrderRow {
  id: string;
  session_id: string;
  restaurant_id: string;
  payload_json: string;
  total_cents: number;
  status: string;
  created_at: string;
}

// ── LLM Intent schema ──────────────────────────────────

export const IntentItemSchema = z.object({
  query: z.string(),
  qty: z.number().int().min(1).default(1),
  notes: z.string().default(''),
  requested_modifiers: z.record(z.string(), z.string()).default({}),
});

export const IntentSchema = z.object({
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
  items: z.array(IntentItemSchema).default([]),
  free_text: z.string().default(''),
});

export type Intent = z.infer<typeof IntentSchema>;
export type IntentItem = z.infer<typeof IntentItemSchema>;

// ── Chat API types ──────────────────────────────────────

export interface ChatRequest {
  session_id: string;
  channel: 'text' | 'voice';
  message?: string;
  audioBase64?: string;
  mimeType?: string;
}

export interface ChatResponse {
  transcript?: string;
  assistantText: string;
  cart: CartItem[];
  state: SessionState;
  ttsAudioBase64?: string;
  ttsMimeType?: string;
  options?: string[];
}
