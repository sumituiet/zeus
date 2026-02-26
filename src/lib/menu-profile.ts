import type { MenuItemFull } from './types';

export type DietType = 'vegan' | 'vegetarian' | 'contains-meat';
export type SpiceLevel = 'none' | 'mild' | 'medium' | 'hot';

export interface MenuProfile {
  diet: DietType;
  spiceLevel: SpiceLevel;
  nutritionIndex: number; // 0-100, higher = lighter/healthier
  traits: string[];
}

function clamp(num: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, num));
}

export function getMenuProfile(item: MenuItemFull): MenuProfile {
  const text = `${item.category} ${item.name} ${item.description} ${item.synonyms.join(' ')}`.toLowerCase();
  const has = (s: string) => text.includes(s);

  const hasMeatWord =
    has('beef') ||
    has('burger') ||
    has('bacon') ||
    has('steak') ||
    has('chicken') ||
    has('ribeye') ||
    has('ham') ||
    has('pork');

  const clearlyVegetarian = has('veggie') || has('vegetarian') || has('salad') || has('fries') || has('onion ring');
  const hasDairyOrEgg = has('cheese') || has('milk') || has('ice cream') || has('butter') || has('cheddar') || has('egg') || has('cheesecake') || has('brownie');

  let diet: DietType = 'contains-meat';
  if (!hasMeatWord && (clearlyVegetarian || has('water') || has('sprite') || has('coca-cola') || has('coke'))) {
    diet = hasDairyOrEgg ? 'vegetarian' : 'vegan';
  } else if (!hasMeatWord) {
    diet = 'vegetarian';
  }

  let spiceLevel: SpiceLevel = 'none';
  if (has('spicy') || has('chili') || has('jalapeno') || has('peri')) spiceLevel = 'hot';
  else if (has('pepper') || has('cajun') || has('buffalo')) spiceLevel = 'medium';
  else if (has('bbq') || has('barbecue')) spiceLevel = 'mild';

  let nutritionIndex = 60;
  if (has('water') || has('salad')) nutritionIndex += 25;
  if (has('grilled')) nutritionIndex += 10;
  if (has('veggie') || has('vegetarian')) nutritionIndex += 8;
  if (item.category.toLowerCase() === 'drinks' && (has('coke') || has('sprite') || has('soda'))) nutritionIndex -= 15;
  if (has('fries') || has('onion rings') || has('fried')) nutritionIndex -= 30;
  if (has('bacon')) nutritionIndex -= 20;
  if (has('burger')) nutritionIndex -= 18;
  if (has('steak')) nutritionIndex -= 10;
  if (item.category.toLowerCase() === 'desserts') nutritionIndex -= 28;
  nutritionIndex = clamp(nutritionIndex, 5, 95);

  const traits: string[] = [];
  if (diet === 'vegan') traits.push('plant-forward');
  if (diet === 'vegetarian') traits.push('meat-free');
  if (has('grilled')) traits.push('grilled');
  if (has('fresh') || has('salad')) traits.push('fresh');
  if (has('protein') || hasMeatWord || has('chicken')) traits.push('protein-rich');
  if (item.category.toLowerCase() === 'desserts') traits.push('sweet');
  if (item.category.toLowerCase() === 'drinks') traits.push('refreshing');

  return { diet, spiceLevel, nutritionIndex, traits };
}

