import {
  type SessionState,
  type CartItem,
  type FullMenu,
  type MenuItemFull,
  type Intent,
  type IntentItem,
} from './types';
import { parseIntent, generateResponse } from './intent';
import { parseIntentWithLangGraph } from './langgraph-intent';
import { matchIntentItems } from './matcher';
import { getMenuItemById, createOrder } from './db';

export interface OrchestrationResult {
  assistantText: string;
  state: SessionState;
  options?: string[];
}

function formatPrice(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function cartTotal(cart: CartItem[]): number {
  return cart.reduce((sum, c) => sum + c.line_total_cents, 0);
}

function cartSummary(cart: CartItem[]): string {
  if (cart.length === 0) return 'Your cart is empty.';
  const lines = cart.map(
    (c) =>
      `${c.qty}x ${c.name}${
        Object.keys(c.modifiers).length
          ? ` (${Object.entries(c.modifiers).map(([k, v]) => `${k}: ${v}`).join(', ')})`
          : ''
      } - ${formatPrice(c.line_total_cents)}`
  );
  lines.push(`Total: ${formatPrice(cartTotal(cart))}`);
  return lines.join('\n');
}

function isConfirmText(text: string): boolean {
  const t = text.toLowerCase();
  return [
    'yes',
    'yep',
    'confirm',
    'place order',
    'place the order',
    'place it',
    'go ahead',
    'submit order',
    'checkout now',
  ].some((p) => t.includes(p));
}

export async function orchestrate(
  userMessage: string,
  state: SessionState,
  menu: FullMenu,
  sessionId: string,
  restaurantId: string
): Promise<OrchestrationResult> {
  const allItems = menu.categories.flatMap((c) => c.items);
  const rawText = userMessage.trim();
  const normalizedText = rawText.toLowerCase();

  // Deterministic command routing for core intents (avoids LLM misclassification).
  if (/\bcheckout\b|\bcheck out\b/i.test(rawText)) {
    return handleCheckout(state, menu);
  }
  if (/^(show cart|view cart|cart)$/i.test(rawText)) {
    return { assistantText: cartSummary(state.cart), state };
  }
  if (/^(cancel)$/i.test(rawText)) {
    return handleCancel(state);
  }

  // Deterministic handling while in confirmation to avoid LLM misclassification loops.
  if (state.phase === 'confirming') {
    const cancelPhrases = ['no', 'cancel', 'stop', 'never mind', 'dont place', "don't place"];

    if (isConfirmText(normalizedText)) {
      return handleConfirm(state, sessionId, restaurantId);
    }
    if (cancelPhrases.some((p) => normalizedText.includes(p))) {
      return handleCancel(state);
    }
  }

  // Deterministic resolution for pending disambiguation.
  if (state.phase === 'disambiguating' && state.pendingQuestions.length > 0) {
    const pending = state.pendingQuestions[0];
    if (pending.type === 'disambiguation') {
      let selected = '';
      const num = parseInt(normalizedText, 10);
      if (!Number.isNaN(num) && num >= 1 && num <= pending.options.length) {
        selected = pending.options[num - 1];
      } else {
        selected =
          pending.options.find((opt) => {
            const lo = opt.toLowerCase();
            return (
              normalizedText === lo ||
              normalizedText.startsWith(lo) ||
              lo.includes(normalizedText)
            );
          }) || '';
      }
      if (selected) {
        return handleSelectOption(
          { action: 'select_option', items: [], free_text: selected },
          state,
          menu,
          allItems
        );
      }

      // If user simply says confirm here, choose the top option.
      if (isConfirmText(normalizedText) && pending.options.length > 0) {
        return handleSelectOption(
          { action: 'select_option', items: [], free_text: pending.options[0] },
          state,
          menu,
          allItems
        );
      }
    }
  }

  // Deterministic resolution for pending modifier answers.
  if (state.phase === 'collecting_modifiers' && state.pendingQuestions.length > 0) {
    const pending = state.pendingQuestions[0];
    if (pending.type === 'modifier') {
      const matched =
        pending.options.find((opt) => {
          const lo = opt.toLowerCase();
          return normalizedText === lo || lo.includes(normalizedText) || normalizedText.includes(lo);
        }) || '';
      if (matched) {
        return handleAnswerModifier(
          { action: 'answer_modifier', items: [], free_text: matched },
          state
        );
      }

      // If user says confirm, use first valid modifier option as explicit default.
      if (isConfirmText(normalizedText) && pending.options.length > 0) {
        return handleAnswerModifier(
          { action: 'answer_modifier', items: [], free_text: pending.options[0] },
          state
        );
      }
    }
  }

  // If user says confirm with items already in cart, place order directly.
  if (state.phase === 'ordering' && state.cart.length > 0 && isConfirmText(normalizedText)) {
    return handleConfirm({ ...state, phase: 'confirming' }, sessionId, restaurantId);
  }

  // Parse intent via LangGraph tool-calling first, then fallback.
  let intent =
    (await parseIntentWithLangGraph(userMessage, menu, state)) ||
    (await parseIntent(userMessage, menu, state));

  // Fallback: if model misclassifies an obvious add request as show_cart/clarify.
  const looksLikeAddRequest = /\b(add|i want|i'd like|can you add|can i get|order)\b/i.test(rawText);
  if ((intent.action === 'show_cart' || intent.action === 'clarify') && looksLikeAddRequest) {
    const fallbackItems = extractAddItemsFromMessage(rawText);
    if (fallbackItems.length > 0) {
      intent = {
        action: 'add_items',
        items: fallbackItems,
        free_text: '',
      };
    }
  }

  // Handle based on current phase and intent
  return handleIntent(intent, userMessage, state, menu, allItems, sessionId, restaurantId);
}

function includesAny(text: string, terms: string[]): boolean {
  return terms.some((t) => text.includes(t));
}

function normalizeItemQuery(query: string): string {
  return query
    .toLowerCase()
    .split('|')[0]
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasCriticalMismatch(query: string, item: MenuItemFull): boolean {
  const q = normalizeItemQuery(query);
  const itemText = `${item.name} ${item.description} ${item.synonyms.join(' ')}`.toLowerCase();

  const wantsDiet = includesAny(q, ['diet', 'zero', 'sugar free', 'sugar-free']);
  const isDietItem = includesAny(itemText, ['diet', 'zero', 'sugar free', 'sugar-free']);
  if (wantsDiet && !isDietItem) return true;

  const wantsSmall = includesAny(q, ['330', '330ml', 'small']);
  const wantsLarge = includesAny(q, ['500', '500ml', 'large', 'big']);
  const isSmallItem = includesAny(itemText, ['330', '330ml', 'small']);
  const isLargeItem = includesAny(itemText, ['500', '500ml', 'large', 'big']);
  if (wantsSmall && isLargeItem) return true;
  if (wantsLarge && isSmallItem) return true;

  const wantsVeg = includesAny(q, ['veggie', 'vegetarian', 'veg']);
  const isVegItem = includesAny(itemText, ['veggie', 'vegetarian', 'veg', 'salad']);
  if (wantsVeg && !isVegItem) return true;

  return false;
}

function buildMismatchHint(query: string): string {
  const q = normalizeItemQuery(query);
  if (includesAny(q, ['diet', 'zero', 'sugar free', 'sugar-free']) && q.includes('coke')) {
    return 'Please pick the exact Coke option you want: Diet Coke 330ml, Coca-Cola 330ml, or Coca-Cola 500ml.';
  }
  if (includesAny(q, ['330', '330ml', 'small', '500', '500ml', 'large', 'big'])) {
    return 'Please pick the exact size you want from the available options.';
  }
  return 'I could not find an exact match for that preference. Please choose from the menu options shown.';
}

function parseQtyPrefix(raw: string): { qty: number; text: string } {
  const trimmed = raw.trim();
  const numMatch = trimmed.match(/^(\d+)\s+(.+)$/);
  if (numMatch) return { qty: Math.max(1, parseInt(numMatch[1], 10)), text: numMatch[2].trim() };

  const wordMap: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
  const wordMatch = trimmed.match(/^(one|two|three|four|five)\s+(.+)$/i);
  if (wordMatch) return { qty: wordMap[wordMatch[1].toLowerCase()] || 1, text: wordMatch[2].trim() };

  return { qty: 1, text: trimmed };
}

function extractAddItemsFromMessage(message: string): IntentItem[] {
  const normalized = message
    .toLowerCase()
    .replace(/^[\s,]*(add|i want|i'd like|can you add|can i get|i need|order)\s+/i, '')
    .replace(/\b(to my cart|to cart|please)\b/g, '')
    .trim();

  const chunks = normalized
    .split(/\s+(?:and|&)\s+|,\s*/i)
    .map((s) => s.replace(/^(a|an|the)\s+/i, '').trim())
    .filter(Boolean);

  const items: IntentItem[] = [];
  for (const chunk of chunks) {
    const { qty, text } = parseQtyPrefix(chunk);
    if (!text) continue;
    items.push({ query: text, qty, notes: '', requested_modifiers: {} });
  }
  return items;
}

async function handleIntent(
  intent: Intent,
  userMessage: string,
  state: SessionState,
  menu: FullMenu,
  allItems: MenuItemFull[],
  sessionId: string,
  restaurantId: string
): Promise<OrchestrationResult> {
  // Reset failure count on successful parse
  state.failureCount = 0;

  switch (intent.action) {
    case 'greet':
      return {
        assistantText: `Hey, welcome to ${menu.restaurant_name}. I’m ready whenever you are, what can I get started for you?`,
        state,
      };

    case 'add_items':
      return handleAddItems(intent, state, menu, allItems);

    case 'remove_items':
      return handleRemoveItems(intent, state, allItems);

    case 'update_quantity':
      return handleUpdateQuantity(intent, state);

    case 'show_cart':
      return {
        assistantText: cartSummary(state.cart),
        state,
      };

    case 'checkout':
      return handleCheckout(state, menu);

    case 'confirm':
      return handleConfirm(state, sessionId, restaurantId);

    case 'cancel':
      return handleCancel(state);

    case 'select_option':
      return handleSelectOption(intent, state, menu, allItems);

    case 'answer_modifier':
      return handleAnswerModifier(intent, state);

    case 'clarify':
    default:
      return handleClarify(intent, state, menu);
  }
}

async function handleAddItems(
  intent: Intent,
  state: SessionState,
  menu: FullMenu,
  allItems: MenuItemFull[]
): Promise<OrchestrationResult> {
  if (intent.items.length === 0) {
    return {
      assistantText: "What would you like to add to your order?",
      state,
    };
  }

  const normalizedIntentItems = intent.items.map((it) => ({
    ...it,
    query: normalizeItemQuery(it.query),
  }));
  const matchResults = await matchIntentItems(normalizedIntentItems, allItems);
  const responses: string[] = [];
  let options: string[] | undefined;

  for (const { intentItem, outcome } of matchResults) {
    if (outcome.type === 'no_match') {
      responses.push(
        `I couldn't find "${intentItem.query}" on our menu. Could you try again or ask to see the menu?`
      );
    } else if (outcome.type === 'ambiguous') {
      // Set disambiguation state
      const ambiguousOptions = outcome.matches.map((m) => m.item.name);
      state.pendingQuestions = [
        {
          type: 'disambiguation',
          options: ambiguousOptions,
          original_query: intentItem.query,
          qty: intentItem.qty,
          requested_modifiers: intentItem.requested_modifiers,
        },
      ];
      state.phase = 'disambiguating';

      const optionsList = ambiguousOptions
        .map((name, i) => `${i + 1}. ${name}`)
        .join('\n');
      responses.push(
        `I found multiple matches for "${intentItem.query}". Which one did you mean?\n${optionsList}`
      );
      options = ambiguousOptions;
      break; // Handle one disambiguation at a time
    } else {
      // Exact match
      const matchedItem = outcome.matches[0].item;

      // Do not silently substitute critical variants (diet/size/veg, etc.)
      if (hasCriticalMismatch(intentItem.query, matchedItem)) {
        responses.push(`I want to confirm before adding: "${intentItem.query}" did not exactly match "${matchedItem.name}". ${buildMismatchHint(intentItem.query)}`);
        continue;
      }

      const customNote = intentItem.notes?.trim();
      if (customNote) {
        if (matchedItem.modifiers.length === 0) {
          responses.push(`You asked for "${matchedItem.name}" with "${customNote}", but this menu item does not expose customizable options yet. I did not add it to avoid mistakes. You can ask me to add it as-is.`);
          continue;
        }
      }

      // Check required modifiers
      const missingModifiers = matchedItem.modifiers.filter(
        (mod) => mod.required && !intentItem.requested_modifiers[mod.name]
      );

      if (missingModifiers.length > 0) {
        const mod = missingModifiers[0];
        state.pendingQuestions = [
          {
            type: 'modifier',
            menu_item_id: matchedItem.id,
            modifier_name: mod.name,
            options: mod.options,
            original_query: intentItem.query,
            qty: intentItem.qty,
            requested_modifiers: intentItem.requested_modifiers,
          },
        ];
        state.phase = 'collecting_modifiers';

        responses.push(
          `For the ${matchedItem.name}, ${mod.name} is required. What would you like? Options: ${mod.options.join(', ')}`
        );
        options = mod.options;
        break; // Handle one at a time
      }

      // Add to cart
      addItemToCart(state, matchedItem, intentItem.qty, intentItem.requested_modifiers);
      responses.push(
        `Added ${intentItem.qty}x ${matchedItem.name} (${formatPrice(matchedItem.price_cents * intentItem.qty)}) to your cart.`
      );
    }
  }

  return {
    assistantText: responses.join('\n'),
    state,
    options,
  };
}

function addItemToCart(
  state: SessionState,
  item: MenuItemFull,
  qty: number,
  modifiers: Record<string, string>
): void {
  // Check if same item with same modifiers exists in cart
  const existingIndex = state.cart.findIndex(
    (c) =>
      c.menu_item_id === item.id &&
      JSON.stringify(c.modifiers) === JSON.stringify(modifiers)
  );

  if (existingIndex >= 0) {
    state.cart[existingIndex].qty += qty;
    state.cart[existingIndex].line_total_cents =
      state.cart[existingIndex].qty * state.cart[existingIndex].unit_price_cents;
  } else {
    state.cart.push({
      menu_item_id: item.id,
      name: item.name,
      qty,
      modifiers,
      unit_price_cents: item.price_cents,
      line_total_cents: item.price_cents * qty,
    });
  }
}

async function handleRemoveItems(
  intent: Intent,
  state: SessionState,
  allItems: MenuItemFull[]
): Promise<OrchestrationResult> {
  if (state.cart.length === 0) {
    return { assistantText: 'Your cart is already empty.', state };
  }

  if (intent.items.length === 0) {
    return { assistantText: 'Which item would you like to remove?', state };
  }

  const responses: string[] = [];

  for (const intentItem of intent.items) {
    // Try to match against cart items
    const cartIndex = state.cart.findIndex(
      (c) => c.name.toLowerCase().includes(intentItem.query.toLowerCase())
    );

    if (cartIndex >= 0) {
      const cartItem = state.cart[cartIndex];
      const qtyToRemove = Math.max(1, intentItem.qty || 1);
      if (cartItem.qty > qtyToRemove) {
        cartItem.qty -= qtyToRemove;
        cartItem.line_total_cents = cartItem.qty * cartItem.unit_price_cents;
        responses.push(`Removed ${qtyToRemove}x ${cartItem.name}. ${cartItem.qty}x remain in your cart.`);
      } else {
        const removed = state.cart.splice(cartIndex, 1)[0];
        responses.push(`Removed ${removed.name} from your cart.`);
      }
    } else {
      responses.push(`"${intentItem.query}" was not found in your cart.`);
    }
  }

  return { assistantText: responses.join('\n'), state };
}

async function handleUpdateQuantity(
  intent: Intent,
  state: SessionState
): Promise<OrchestrationResult> {
  if (state.cart.length === 0) {
    return { assistantText: 'Your cart is empty.', state };
  }

  if (intent.items.length === 0) {
    return { assistantText: 'Which item quantity would you like to change?', state };
  }

  const responses: string[] = [];

  for (const intentItem of intent.items) {
    const cartIndex = state.cart.findIndex(
      (c) => c.name.toLowerCase().includes(intentItem.query.toLowerCase())
    );

    if (cartIndex < 0) {
      responses.push(`"${intentItem.query}" is not in your cart.`);
      continue;
    }

    const nextQty = Math.max(0, Math.floor(intentItem.qty || 0));
    const cartItem = state.cart[cartIndex];

    if (nextQty === 0) {
      state.cart.splice(cartIndex, 1);
      responses.push(`Removed ${cartItem.name} from your cart.`);
      continue;
    }

    cartItem.qty = nextQty;
    cartItem.line_total_cents = cartItem.qty * cartItem.unit_price_cents;
    responses.push(`Updated ${cartItem.name} to ${cartItem.qty}x.`);
  }

  if (state.phase === 'confirming' && state.cart.length === 0) {
    state.phase = 'ordering';
  }

  return { assistantText: responses.join('\n'), state };
}

async function handleCheckout(
  state: SessionState,
  menu: FullMenu
): Promise<OrchestrationResult> {
  if (state.cart.length === 0) {
    return {
      assistantText: "Your cart is empty. Add some items first!",
      state,
    };
  }

  state.phase = 'confirming';

  const readback = state.cart
    .map(
      (c) =>
        `${c.qty}x ${c.name}${
          Object.keys(c.modifiers).length
            ? ` (${Object.entries(c.modifiers).map(([k, v]) => `${k}: ${v}`).join(', ')})`
            : ''
        }`
    )
    .join(', ');

  const total = formatPrice(cartTotal(state.cart));

  return {
    assistantText: `Here's your order summary:\n${readback}\n\nTotal: ${total}\n\nShall I place this order? (Yes/No)`,
    state,
    options: ['Place Order', 'Cancel'],
  };
}

async function handleConfirm(
  state: SessionState,
  sessionId: string,
  restaurantId: string
): Promise<OrchestrationResult> {
  if (state.phase !== 'confirming') {
    return {
      assistantText: "There's nothing to confirm right now. Would you like to add items or checkout?",
      state,
    };
  }

  // Place the order
  const total = cartTotal(state.cart);
  const orderId = createOrder(sessionId, restaurantId, state.cart, total);


  return {
    assistantText: `Your order has been placed! Order ID: ${orderId}\nTotal: ${formatPrice(total)}\n\nThank you for ordering! You can start a new order anytime.`,
    state: { ...state, cart: [], phase: 'ordering', pendingQuestions: [] },
  };
}

async function handleCancel(state: SessionState): Promise<OrchestrationResult> {
  if (state.phase === 'confirming') {
    state.phase = 'ordering';
    return {
      assistantText: "Order cancelled. Your cart items are still saved. Would you like to modify anything?",
      state,
    };
  }

  if (state.phase === 'disambiguating' || state.phase === 'collecting_modifiers') {
    state.pendingQuestions = [];
    state.phase = 'ordering';
    return {
      assistantText: "No problem, cancelled. What else can I help you with?",
      state,
    };
  }

  // Clear everything
  state.cart = [];
  state.pendingQuestions = [];
  state.phase = 'ordering';
  return {
    assistantText: "Cart cleared. Starting fresh! What would you like to order?",
    state,
  };
}

async function handleSelectOption(
  intent: Intent,
  state: SessionState,
  menu: FullMenu,
  allItems: MenuItemFull[]
): Promise<OrchestrationResult> {
  if (state.phase !== 'disambiguating' || state.pendingQuestions.length === 0) {
    return {
      assistantText: "I'm not sure what you're selecting. Could you tell me what you'd like to order?",
      state: { ...state, phase: 'ordering' },
    };
  }

  const pending = state.pendingQuestions[0];
  const selection = intent.free_text.trim();

  // Try to match selection to options
  let matchedItemName: string | undefined;

  // Try numeric selection
  const num = parseInt(selection);
  if (!isNaN(num) && num >= 1 && num <= pending.options.length) {
    matchedItemName = pending.options[num - 1];
  }

  // Try text match
  if (!matchedItemName) {
    const lower = selection.toLowerCase();
    matchedItemName = pending.options.find(
      (opt) => opt.toLowerCase().includes(lower) || lower.includes(opt.toLowerCase())
    );
  }

  if (!matchedItemName) {
    return {
      assistantText: `I didn't understand your selection. Please choose from:\n${pending.options.map((o, i) => `${i + 1}. ${o}`).join('\n')}`,
      state,
      options: pending.options,
    };
  }

  // Find the menu item
  const menuItem = allItems.find((item) => item.name === matchedItemName);
  if (!menuItem) {
    state.pendingQuestions = [];
    state.phase = 'ordering';
    return {
      assistantText: "Something went wrong finding that item. Could you try again?",
      state,
    };
  }

  const qty = pending.qty || 1;
  const requestedMods = pending.requested_modifiers || {};

  // Check required modifiers
  const missingModifiers = menuItem.modifiers.filter(
    (mod) => mod.required && !requestedMods[mod.name]
  );

  if (missingModifiers.length > 0) {
    const mod = missingModifiers[0];
    state.pendingQuestions = [
      {
        type: 'modifier',
        menu_item_id: menuItem.id,
        modifier_name: mod.name,
        options: mod.options,
        original_query: pending.original_query,
        qty,
        requested_modifiers: requestedMods,
      },
    ];
    state.phase = 'collecting_modifiers';

    return {
      assistantText: `For the ${menuItem.name}, ${mod.name} is required. What would you like? Options: ${mod.options.join(', ')}`,
      state,
      options: mod.options,
    };
  }

  // Add to cart
  addItemToCart(state, menuItem, qty, requestedMods);
  state.pendingQuestions = [];
  state.phase = 'ordering';

  return {
    assistantText: `Added ${qty}x ${menuItem.name} (${formatPrice(menuItem.price_cents * qty)}) to your cart. Anything else?`,
    state,
  };
}

async function handleAnswerModifier(
  intent: Intent,
  state: SessionState
): Promise<OrchestrationResult> {
  if (state.phase !== 'collecting_modifiers' || state.pendingQuestions.length === 0) {
    return {
      assistantText: "I wasn't asking about a modifier. What would you like to order?",
      state: { ...state, phase: 'ordering' },
    };
  }

  const pending = state.pendingQuestions[0];
  const answer = intent.free_text.trim().toLowerCase();

  // Match answer to options
  const matchedOption = pending.options.find(
    (opt) => opt.toLowerCase() === answer || opt.toLowerCase().includes(answer) || answer.includes(opt.toLowerCase())
  );

  if (!matchedOption) {
    return {
      assistantText: `"${intent.free_text}" is not a valid option. Please choose: ${pending.options.join(', ')}`,
      state,
      options: pending.options,
    };
  }

  // Get menu item
  const menuItem = getMenuItemById(pending.menu_item_id!);
  if (!menuItem) {
    state.pendingQuestions = [];
    state.phase = 'ordering';
    return { assistantText: "Something went wrong. Please try again.", state };
  }

  const requestedMods = { ...(pending.requested_modifiers || {}), [pending.modifier_name!]: matchedOption };

  // Check for more required modifiers
  const remaining = menuItem.modifiers.filter(
    (mod) => mod.required && !requestedMods[mod.name]
  );

  if (remaining.length > 0) {
    const next = remaining[0];
    state.pendingQuestions = [
      {
        type: 'modifier',
        menu_item_id: menuItem.id,
        modifier_name: next.name,
        options: next.options,
        original_query: pending.original_query,
        qty: pending.qty,
        requested_modifiers: requestedMods,
      },
    ];

    return {
      assistantText: `Got it, ${pending.modifier_name}: ${matchedOption}. Now, what ${next.name} would you like? Options: ${next.options.join(', ')}`,
      state,
      options: next.options,
    };
  }

  // All modifiers collected, add to cart
  const qty = pending.qty || 1;
  addItemToCart(state, menuItem, qty, requestedMods);
  state.pendingQuestions = [];
  state.phase = 'ordering';

  const modStr = Object.entries(requestedMods)
    .map(([k, v]) => `${k}: ${v}`)
    .join(', ');

  return {
    assistantText: `Added ${qty}x ${menuItem.name} (${modStr}) - ${formatPrice(menuItem.price_cents * qty)} to your cart. Anything else?`,
    state,
  };
}

async function handleClarify(
  intent: Intent,
  state: SessionState,
  menu: FullMenu
): Promise<OrchestrationResult> {
  // If there are pending questions, try to interpret the user's answer in context
  if (state.pendingQuestions.length > 0 && intent.free_text) {
    const pending = state.pendingQuestions[0];

    if (pending.type === 'disambiguation') {
      // Try to match free_text against options
      const lower = intent.free_text.toLowerCase();
      const matched = pending.options.find(
        (opt) => opt.toLowerCase().includes(lower) || lower.includes(opt.toLowerCase())
      );
      if (matched) {
        return handleSelectOption(
          { ...intent, action: 'select_option', free_text: matched },
          state,
          menu,
          menu.categories.flatMap((c) => c.items)
        );
      }
    }

    if (pending.type === 'modifier') {
      const matched = pending.options.find(
        (opt) => opt.toLowerCase().includes(intent.free_text.toLowerCase()) || intent.free_text.toLowerCase().includes(opt.toLowerCase())
      );
      if (matched) {
        return handleAnswerModifier(
          { ...intent, action: 'answer_modifier', free_text: matched },
          state
        );
      }
    }
  }

  // Generate a helpful response
  const response = await generateResponse(
    `The customer said: "${intent.free_text}". Help them with their order. If they seem confused, offer to show the menu or suggest popular items.`,
    menu,
    state
  );

  return { assistantText: response, state };
}

/**
 * Handle failures (ASR empty, etc.)
 */
export function handleFailure(state: SessionState): OrchestrationResult {
  state.failureCount++;

  if (state.failureCount >= 3) {
    // Recover to a safe state instead of trapping the user in a dead-end.
    state.pendingQuestions = [];
    state.phase = 'ordering';
    return {
      assistantText:
        "I'm having trouble understanding audio right now. Please type your request, for example: \"add 1 classic burger and 1 coke\". You can also say \"show cart\" or click Reset to start over.",
      state,
      options: ['Show Cart', 'Checkout', 'Reset'],
    };
  }

  return {
    assistantText: "I didn't catch that. Please repeat, or type your order.",
    state,
  };
}
