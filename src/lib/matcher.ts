import Fuse from 'fuse.js';
import { ollamaEmbed, cosineSimilarity } from './ollama';
import type { MenuItemFull, IntentItem } from './types';

export interface MatchResult {
  item: MenuItemFull;
  score: number;
}

export interface MatchOutcome {
  type: 'exact' | 'ambiguous' | 'no_match';
  matches: MatchResult[];
}

// Embedding cache keyed by text
const embeddingCache = new Map<string, number[]>();

async function getEmbedding(text: string): Promise<number[]> {
  const cached = embeddingCache.get(text);
  if (cached) return cached;
  try {
    const emb = await ollamaEmbed(text);
    embeddingCache.set(text, emb);
    return emb;
  } catch (err) {
    console.error('Embedding failed, falling back to lexical only:', err);
    return [];
  }
}

/**
 * Build searchable texts for a menu item (name + synonyms).
 */
function buildSearchTexts(item: MenuItemFull): string[] {
  return [item.name.toLowerCase(), ...item.synonyms.map((s) => s.toLowerCase())];
}

function normalizeQuery(query: string): string {
  return query
    .toLowerCase()
    .split('|')[0]
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Match a user query against menu items using hybrid scoring.
 * Uses Fuse.js for lexical matching + Ollama embeddings for semantic matching.
 */
export async function matchMenuItem(
  query: string,
  menuItems: MenuItemFull[],
  options?: { threshold?: number; margin?: number }
): Promise<MatchOutcome> {
  const threshold = options?.threshold ?? 0.35;
  const margin = options?.margin ?? 0.15;
  const normalizedQuery = normalizeQuery(query);

  if (!normalizedQuery) {
    return { type: 'no_match', matches: [] };
  }

  // If user explicitly asks for a diet/zero variant, prefer only those candidates.
  if (/\b(diet|zero|sugar[- ]?free)\b/.test(normalizedQuery)) {
    const dietCandidates = menuItems.filter((item) => {
      const text = `${item.name} ${item.description} ${item.synonyms.join(' ')}`.toLowerCase();
      return /\b(diet|zero|sugar[- ]?free)\b/.test(text);
    });
    if (dietCandidates.length === 1) {
      return { type: 'exact', matches: [{ item: dietCandidates[0], score: 1 }] };
    }
  }

  // Deterministic shortcut: exact/near-exact string matches should bypass ambiguity.
  const strictMatches = menuItems.filter((item) => {
    const name = item.name.toLowerCase();
    if (normalizedQuery === name) return true;
    if (normalizedQuery.startsWith(name)) return true;
    return item.synonyms.some((s) => normalizedQuery === s.toLowerCase());
  });
  if (strictMatches.length === 1) {
    return {
      type: 'exact',
      matches: [{ item: strictMatches[0], score: 1 }],
    };
  }

  // Build flat list for Fuse.js
  const fuseItems = menuItems.flatMap((item) =>
    buildSearchTexts(item).map((text) => ({ text, item }))
  );

  const fuse = new Fuse(fuseItems, {
    keys: ['text'],
    threshold: 0.5,
    includeScore: true,
    isCaseSensitive: false,
  });

  const fuseResults = fuse.search(normalizedQuery);

  // Build a score map: menu_item_id -> best fuse score (inverted: 1 - fuseScore so higher = better)
  const scoreMap = new Map<string, { item: MenuItemFull; lexicalScore: number }>();

  for (const result of fuseResults) {
    const itemId = result.item.item.id;
    const score = 1 - (result.score ?? 1);
    const existing = scoreMap.get(itemId);
    if (!existing || score > existing.lexicalScore) {
      scoreMap.set(itemId, { item: result.item.item, lexicalScore: score });
    }
  }

  // Also add items not found by Fuse with score 0
  for (const item of menuItems) {
    if (!scoreMap.has(item.id)) {
      scoreMap.set(item.id, { item, lexicalScore: 0 });
    }
  }

  // Semantic scoring via embeddings
  let queryEmbedding: number[] = [];
  try {
    queryEmbedding = await getEmbedding(normalizedQuery);
  } catch {}

  const scored: MatchResult[] = [];

  for (const { item, lexicalScore } of Array.from(scoreMap.values())) {
    let semanticScore = 0;

    if (queryEmbedding.length > 0) {
      // Get embedding for item name
      const itemEmb = await getEmbedding(item.name.toLowerCase());
      if (itemEmb.length > 0) {
        semanticScore = cosineSimilarity(queryEmbedding, itemEmb);
        // Normalize semantic score to 0-1 range (cosine can be -1 to 1, but usually 0-1 for text)
        semanticScore = Math.max(0, semanticScore);
      }
    }

    // Combine: 50% lexical + 50% semantic (if available), otherwise 100% lexical
    const combinedScore =
      queryEmbedding.length > 0
        ? 0.5 * lexicalScore + 0.5 * semanticScore
        : lexicalScore;

    if (combinedScore > 0.05) {
      scored.push({ item, score: combinedScore });
    }
  }

  // Sort by score descending
  scored.sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return { type: 'no_match', matches: [] };
  }

  const top = scored[0];

  if (top.score < threshold) {
    return { type: 'no_match', matches: scored.slice(0, 5) };
  }

  // Check if second is close enough to be ambiguous
  if (scored.length > 1) {
    const second = scored[1];
    if (top.score - second.score < margin && second.score >= threshold) {
      // Ambiguous - return top candidates
      const ambiguousCandidates = scored.filter(
        (s) => top.score - s.score < margin && s.score >= threshold
      );
      return { type: 'ambiguous', matches: ambiguousCandidates.slice(0, 5) };
    }
  }

  return { type: 'exact', matches: [top] };
}

/**
 * Process the items from an intent and match them against the menu.
 */
export async function matchIntentItems(
  intentItems: IntentItem[],
  menuItems: MenuItemFull[]
): Promise<
  Array<{
    intentItem: IntentItem;
    outcome: MatchOutcome;
  }>
> {
  const results = [];
  for (const intentItem of intentItems) {
    const outcome = await matchMenuItem(intentItem.query, menuItems);
    results.push({ intentItem, outcome });
  }
  return results;
}
