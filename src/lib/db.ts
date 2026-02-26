import Database from 'better-sqlite3';
import path from 'path';
import {
  type Restaurant,
  type MenuItem,
  type MenuSynonym,
  type Modifier,
  type ModifierParsed,
  type MenuItemFull,
  type MenuCategory,
  type FullMenu,
  type SessionRow,
  type SessionState,
  type OrderRow,
  DEFAULT_SESSION_STATE,
} from './types';
import { v4 as uuidv4 } from 'uuid';

const DB_PATH = process.env.DB_PATH || '/data/app.db';

let _db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (_db) return _db;

  const dir = path.dirname(DB_PATH);
  const fs = require('fs');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  _db = new Database(DB_PATH);
  _db.pragma('journal_mode = WAL');
  _db.pragma('foreign_keys = ON');

  initSchema(_db);
  seedIfEmpty(_db);

  return _db;
}

function initSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS menu_items (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price_cents INTEGER NOT NULL,
      calories_kcal INTEGER NOT NULL DEFAULT 0,
      protein_g REAL NOT NULL DEFAULT 0,
      available INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS menu_synonyms (
      id TEXT PRIMARY KEY,
      menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
      synonym TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS modifiers (
      id TEXT PRIMARY KEY,
      menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
      name TEXT NOT NULL,
      required INTEGER NOT NULL DEFAULT 0,
      options_json TEXT NOT NULL DEFAULT '[]'
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      state_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      restaurant_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      total_cents INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Backward-compatible migrations for existing DB files.
  try {
    db.exec('ALTER TABLE menu_items ADD COLUMN calories_kcal INTEGER NOT NULL DEFAULT 0');
  } catch {}
  try {
    db.exec('ALTER TABLE menu_items ADD COLUMN protein_g REAL NOT NULL DEFAULT 0');
  } catch {}
}

function seedIfEmpty(db: Database.Database) {
  const rid = 'demo';
  db.prepare('INSERT OR IGNORE INTO restaurants (id, name) VALUES (?, ?)').run(rid, 'Zeus Grill House');

  const items: Array<{
    id: string;
    cat: string;
    name: string;
    desc: string;
    price: number;
    calories_kcal: number;
    protein_g: number;
    synonyms: string[];
    modifiers: Array<{ name: string; required: boolean; options: string[] }>;
  }> = [
    // Drinks
    {
      id: 'coke-330',
      cat: 'Drinks',
      name: 'Coca-Cola 330ml',
      desc: 'Classic Coca-Cola in a 330ml can',
      price: 250,
      calories_kcal: 139,
      protein_g: 0,
      synonyms: ['coke small', 'small coke', 'coke 330', 'coca cola small', 'can of coke'],
      modifiers: [],
    },
    {
      id: 'coke-500',
      cat: 'Drinks',
      name: 'Coca-Cola 500ml',
      desc: 'Classic Coca-Cola in a 500ml bottle',
      price: 350,
      calories_kcal: 210,
      protein_g: 0,
      synonyms: ['coke large', 'large coke', 'coke 500', 'coca cola large', 'big coke', 'bottle of coke'],
      modifiers: [],
    },
    {
      id: 'diet-coke-330',
      cat: 'Drinks',
      name: 'Diet Coke 330ml',
      desc: 'Sugar-free Diet Coke in a 330ml can',
      price: 260,
      calories_kcal: 1,
      protein_g: 0,
      synonyms: ['diet coke', 'coke zero', 'zero coke', 'sugar free coke'],
      modifiers: [],
    },
    {
      id: 'sprite-330',
      cat: 'Drinks',
      name: 'Sprite 330ml',
      desc: 'Lemon-lime soda 330ml can',
      price: 250,
      calories_kcal: 140,
      protein_g: 0,
      synonyms: ['sprite', 'lemon lime soda'],
      modifiers: [],
    },
    {
      id: 'water-500',
      cat: 'Drinks',
      name: 'Water 500ml',
      desc: 'Still mineral water',
      price: 150,
      calories_kcal: 0,
      protein_g: 0,
      synonyms: ['water', 'mineral water', 'still water'],
      modifiers: [],
    },
    {
      id: 'orange-juice-300',
      cat: 'Drinks',
      name: 'Fresh Orange Juice 300ml',
      desc: 'Freshly squeezed orange juice',
      price: 420,
      calories_kcal: 130,
      protein_g: 2,
      synonyms: ['orange juice', 'fresh juice', 'oj'],
      modifiers: [],
    },
    // Burgers
    {
      id: 'classic-burger',
      cat: 'Burgers',
      name: 'Classic Burger',
      desc: 'Beef patty with lettuce, tomato, onion, pickles',
      price: 899,
      calories_kcal: 620,
      protein_g: 30,
      synonyms: ['burger', 'hamburger', 'regular burger', 'plain burger', 'basic burger'],
      modifiers: [],
    },
    {
      id: 'cheese-burger',
      cat: 'Burgers',
      name: 'Cheese Burger',
      desc: 'Beef patty with cheddar cheese, lettuce, tomato',
      price: 999,
      calories_kcal: 700,
      protein_g: 34,
      synonyms: ['cheeseburger', 'cheese burger', 'burger with cheese'],
      modifiers: [],
    },
    {
      id: 'bacon-burger',
      cat: 'Burgers',
      name: 'Bacon Burger',
      desc: 'Beef patty with crispy bacon, cheddar, BBQ sauce',
      price: 1199,
      calories_kcal: 810,
      protein_g: 40,
      synonyms: ['bacon burger', 'bacon cheeseburger', 'bbq burger'],
      modifiers: [],
    },
    {
      id: 'veggie-burger',
      cat: 'Burgers',
      name: 'Veggie Burger',
      desc: 'Plant-based patty with fresh vegetables',
      price: 999,
      calories_kcal: 470,
      protein_g: 20,
      synonyms: ['vegetarian burger', 'veg burger', 'plant burger', 'veggie'],
      modifiers: [],
    },
    {
      id: 'double-cheese-burger',
      cat: 'Burgers',
      name: 'Double Cheese Burger',
      desc: 'Two beef patties, double cheddar, onions and house sauce',
      price: 1399,
      calories_kcal: 980,
      protein_g: 52,
      synonyms: ['double burger', 'double cheeseburger', 'big burger'],
      modifiers: [],
    },
    // Mains
    {
      id: 'steak',
      cat: 'Mains',
      name: 'Ribeye Steak',
      desc: '10oz ribeye steak served with mashed potatoes and vegetables',
      price: 2499,
      calories_kcal: 780,
      protein_g: 56,
      synonyms: ['steak', 'ribeye', 'beef steak', 'rib eye'],
      modifiers: [
        { name: 'temperature', required: true, options: ['rare', 'medium-rare', 'medium', 'medium-well', 'well-done'] },
      ],
    },
    {
      id: 'chicken-breast',
      cat: 'Mains',
      name: 'Grilled Chicken Breast',
      desc: 'Herb-marinated grilled chicken breast with salad',
      price: 1499,
      calories_kcal: 430,
      protein_g: 48,
      synonyms: ['chicken', 'grilled chicken', 'chicken breast'],
      modifiers: [],
    },
    {
      id: 'salmon-bowl',
      cat: 'Mains',
      name: 'Grilled Salmon Bowl',
      desc: 'Grilled salmon with quinoa, greens, cucumber and lemon dressing',
      price: 1799,
      calories_kcal: 520,
      protein_g: 39,
      synonyms: ['salmon bowl', 'healthy salmon', 'protein bowl'],
      modifiers: [],
    },
    {
      id: 'chicken-wrap',
      cat: 'Mains',
      name: 'Grilled Chicken Wrap',
      desc: 'Whole wheat wrap with grilled chicken, lettuce and yogurt sauce',
      price: 1299,
      calories_kcal: 490,
      protein_g: 35,
      synonyms: ['chicken wrap', 'wrap', 'protein wrap'],
      modifiers: [],
    },
    {
      id: 'vegan-bowl',
      cat: 'Mains',
      name: 'Vegan Power Bowl',
      desc: 'Quinoa, chickpeas, avocado, kale and roasted vegetables',
      price: 1399,
      calories_kcal: 460,
      protein_g: 19,
      synonyms: ['vegan bowl', 'power bowl', 'plant bowl'],
      modifiers: [],
    },
    // Sides
    {
      id: 'fries',
      cat: 'Sides',
      name: 'French Fries',
      desc: 'Crispy golden french fries',
      price: 399,
      calories_kcal: 365,
      protein_g: 4,
      synonyms: ['fries', 'chips', 'french fries', 'frites'],
      modifiers: [
        { name: 'size', required: false, options: ['regular', 'large'] },
      ],
    },
    {
      id: 'onion-rings',
      cat: 'Sides',
      name: 'Onion Rings',
      desc: 'Beer-battered onion rings',
      price: 499,
      calories_kcal: 430,
      protein_g: 5,
      synonyms: ['onion rings', 'rings'],
      modifiers: [],
    },
    {
      id: 'salad',
      cat: 'Sides',
      name: 'Garden Salad',
      desc: 'Fresh mixed greens with vinaigrette',
      price: 599,
      calories_kcal: 180,
      protein_g: 4,
      synonyms: ['salad', 'garden salad', 'side salad', 'green salad'],
      modifiers: [],
    },
    {
      id: 'sweet-potato-fries',
      cat: 'Sides',
      name: 'Sweet Potato Fries',
      desc: 'Crispy sweet potato fries with light seasoning',
      price: 549,
      calories_kcal: 320,
      protein_g: 3,
      synonyms: ['sweet fries', 'sweet potato', 'healthy fries'],
      modifiers: [],
    },
    {
      id: 'protein-salad',
      cat: 'Sides',
      name: 'Chicken Protein Salad',
      desc: 'Mixed greens with grilled chicken, cucumber, tomatoes and olive oil',
      price: 899,
      calories_kcal: 310,
      protein_g: 32,
      synonyms: ['protein salad', 'chicken salad', 'high protein salad'],
      modifiers: [],
    },
    // Desserts
    {
      id: 'brownie',
      cat: 'Desserts',
      name: 'Chocolate Brownie',
      desc: 'Warm chocolate brownie with vanilla ice cream',
      price: 699,
      calories_kcal: 540,
      protein_g: 6,
      synonyms: ['brownie', 'chocolate brownie', 'dessert brownie'],
      modifiers: [],
    },
    {
      id: 'cheesecake',
      cat: 'Desserts',
      name: 'New York Cheesecake',
      desc: 'Classic NY-style cheesecake with berry compote',
      price: 799,
      calories_kcal: 620,
      protein_g: 10,
      synonyms: ['cheesecake', 'cheese cake', 'ny cheesecake'],
      modifiers: [],
    },
    {
      id: 'greek-yogurt-parfait',
      cat: 'Desserts',
      name: 'Greek Yogurt Parfait',
      desc: 'Greek yogurt layered with berries and granola',
      price: 649,
      calories_kcal: 290,
      protein_g: 14,
      synonyms: ['yogurt parfait', 'healthy dessert', 'protein dessert'],
      modifiers: [],
    },
  ];

  const insertItem = db.prepare(
    'INSERT OR REPLACE INTO menu_items (id, restaurant_id, category, name, description, price_cents, calories_kcal, protein_g, available) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)'
  );
  const deleteSynonyms = db.prepare('DELETE FROM menu_synonyms WHERE menu_item_id = ?');
  const deleteModifiers = db.prepare('DELETE FROM modifiers WHERE menu_item_id = ?');
  const insertSynonym = db.prepare('INSERT INTO menu_synonyms (id, menu_item_id, synonym) VALUES (?, ?, ?)');
  const insertModifier = db.prepare('INSERT INTO modifiers (id, menu_item_id, name, required, options_json) VALUES (?, ?, ?, ?, ?)');

  const seedTx = db.transaction(() => {
    for (const item of items) {
      insertItem.run(item.id, rid, item.cat, item.name, item.desc, item.price, item.calories_kcal, item.protein_g);

      deleteSynonyms.run(item.id);
      deleteModifiers.run(item.id);

      for (let i = 0; i < item.synonyms.length; i++) {
        const syn = item.synonyms[i];
        insertSynonym.run(`${item.id}-syn-${i + 1}`, item.id, syn);
      }
      for (let i = 0; i < item.modifiers.length; i++) {
        const mod = item.modifiers[i];
        insertModifier.run(`${item.id}-mod-${i + 1}`, item.id, mod.name, mod.required ? 1 : 0, JSON.stringify(mod.options));
      }
    }
  });
  seedTx();

  console.log(`Demo menu upserted (${items.length} items) with nutrition data.`);
}

// ── Query helpers ───────────────────────────────────────

export function getRestaurant(id: string): Restaurant | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM restaurants WHERE id = ?').get(id) as Restaurant | undefined;
}

export function getMenuItems(restaurantId: string): MenuItem[] {
  const db = getDb();
  return db.prepare('SELECT * FROM menu_items WHERE restaurant_id = ? AND available = 1').all(restaurantId) as MenuItem[];
}

export function getSynonyms(menuItemId: string): MenuSynonym[] {
  const db = getDb();
  return db.prepare('SELECT * FROM menu_synonyms WHERE menu_item_id = ?').all(menuItemId) as MenuSynonym[];
}

export function getModifiers(menuItemId: string): ModifierParsed[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM modifiers WHERE menu_item_id = ?').all(menuItemId) as Modifier[];
  return rows.map((r) => ({
    ...r,
    required: !!r.required,
    options: JSON.parse(r.options_json),
  }));
}

export function getFullMenu(restaurantId: string): FullMenu | null {
  const restaurant = getRestaurant(restaurantId);
  if (!restaurant) return null;

  const items = getMenuItems(restaurantId);
  const fullItems: MenuItemFull[] = items.map((item) => ({
    ...item,
    available: !!item.available,
    synonyms: getSynonyms(item.id).map((s) => s.synonym),
    modifiers: getModifiers(item.id),
  }));

  const categoryMap = new Map<string, MenuItemFull[]>();
  for (const item of fullItems) {
    const list = categoryMap.get(item.category) || [];
    list.push(item);
    categoryMap.set(item.category, list);
  }

  const categories: MenuCategory[] = [];
  categoryMap.forEach((catItems, category) => {
    categories.push({ category, items: catItems });
  });

  return {
    restaurant_id: restaurantId,
    restaurant_name: restaurant.name,
    categories,
  };
}

export function getMenuItemById(id: string): MenuItemFull | null {
  const db = getDb();
  const item = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(id) as MenuItem | undefined;
  if (!item) return null;
  return {
    ...item,
    available: !!item.available,
    synonyms: getSynonyms(item.id).map((s) => s.synonym),
    modifiers: getModifiers(item.id),
  };
}

export function getAllMenuItemsFull(restaurantId: string): MenuItemFull[] {
  const items = getMenuItems(restaurantId);
  return items.map((item) => ({
    ...item,
    available: !!item.available,
    synonyms: getSynonyms(item.id).map((s) => s.synonym),
    modifiers: getModifiers(item.id),
  }));
}

// ── Session helpers ─────────────────────────────────────

export function createSession(restaurantId: string): string {
  const db = getDb();
  const id = uuidv4();
  const state = JSON.stringify(DEFAULT_SESSION_STATE);
  db.prepare(
    'INSERT INTO sessions (id, restaurant_id, state_json) VALUES (?, ?, ?)'
  ).run(id, restaurantId, state);
  return id;
}

export function getSession(id: string): SessionRow | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined;
}

export function updateSessionState(id: string, state: SessionState): void {
  const db = getDb();
  db.prepare('UPDATE sessions SET state_json = ?, updated_at = datetime(\'now\') WHERE id = ?').run(
    JSON.stringify(state),
    id
  );
}

// ── Order helpers ───────────────────────────────────────

export function createOrder(
  sessionId: string,
  restaurantId: string,
  payload: unknown,
  totalCents: number
): string {
  const db = getDb();
  const id = uuidv4();
  db.prepare(
    'INSERT INTO orders (id, session_id, restaurant_id, payload_json, total_cents, status) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, sessionId, restaurantId, JSON.stringify(payload), totalCents, 'confirmed');
  return id;
}

export function getOrder(id: string): OrderRow | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as OrderRow | undefined;
}
