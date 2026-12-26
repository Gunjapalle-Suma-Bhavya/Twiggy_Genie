import { getDb } from '../db/index.js';
import {
  CONFIRMATION_TTL_MS,
  HIGH_VALUE_THRESHOLD,
  type CartItemView,
  type CartView,
  type Diet,
  type Dish,
  type OrderItemView,
  type OrderStatus,
  type OrderView,
  type Restaurant,
  type SanitizedRestaurant,
  type UserProfile,
  type VegType,
} from '../types.js';
import {
  calculateEta,
  checkAllergenCompliance,
  checkDietCompliance,
  computeCartHash,
  generateConfirmationId,
  generateGroupCode,
  generateOrderId,
  normalizeAllergens,
  normalizeDiet,
  sanitizeCatalogText,
} from '../lib/security.js';
import { getUserById } from './auth.js';
import { emitOrderUpdate } from './orderSimulator.js';

export class GuardrailError extends Error {
  public readonly code: string;
  public readonly details?: Record<string, unknown>;
  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'GuardrailError';
    this.code = code;
    this.details = details;
  }
}

interface RestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: number;
  price_band: number;
}

interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: number;
  spice_level: number;
  allergens_json: string;
  price: number;
  prep_minutes: number;
  rating: number;
}

function rowToRestaurant(r: RestaurantRow): Restaurant {
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    description: r.description,
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    open_hours: r.open_hours,
    is_open: Boolean(r.is_open),
    price_band: r.price_band,
  };
}

function rowToDish(d: DishRow): Dish {
  return {
    id: d.id,
    restaurant_id: d.restaurant_id,
    name: d.name,
    veg_type: d.veg_type,
    jain_friendly: Boolean(d.jain_friendly),
    spice_level: d.spice_level,
    allergens: JSON.parse(d.allergens_json || '[]') as string[],
    price: d.price,
    prep_minutes: d.prep_minutes,
    rating: d.rating,
  };
}

function sanitizeRestaurant(
  r: Restaurant,
  user: Pick<UserProfile, 'lat' | 'lng'>,
  stats: { avg_prep: number; min_price: number; max_price: number; matching_dish_count: number }
): SanitizedRestaurant {
  const { sanitized, injection_detected, warning } = sanitizeCatalogText(r.description);
  const eta = calculateEta(stats.avg_prep, r.lat, r.lng, user.lat, user.lng);
  return {
    ...r,
    description: sanitized,
    distance_km: eta.distance_km,
    travel_minutes: eta.travel_minutes,
    estimated_eta_minutes: eta.eta_minutes,
    avg_prep_minutes: stats.avg_prep,
    min_price: stats.min_price,
    max_price: stats.max_price,
    matching_dish_count: stats.matching_dish_count,
    injection_detected,
    ...(warning ? { untrusted_data_warning: warning } : {}),
  };
}

export interface SearchRestaurantsParams {
  query?: string;
  city?: string;
  cuisine?: string;
  veg_only?: boolean;
  jain_only?: boolean;
  min_rating?: number;
  max_price?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  open_only?: boolean;
  respect_profile?: boolean;
  limit?: number;
}

export function searchRestaurants(
  userId: string,
  params: SearchRestaurantsParams = {}
): { restaurants: SanitizedRestaurant[]; total_matches: number; applied_filters: Record<string, unknown> } {
  const db = getDb();
  const user = getUserById(userId);
  if (!user) throw new Error('User not found.');

  const city = params.city?.trim() || user.city;
  const where: string[] = [];
  const bindings: (string | number)[] = [];

  if (city && city.toLowerCase() !== 'all') {
    where.push('LOWER(city) = LOWER(?)');
    bindings.push(city);
  }
  if (params.cuisine) {
    where.push('LOWER(cuisine) LIKE LOWER(?)');
    bindings.push(`%${params.cuisine.trim()}%`);
  }
  if (typeof params.min_rating === 'number') {
    where.push('rating >= ?');
    bindings.push(params.min_rating);
  }
  if (params.open_only) {
    where.push('is_open = 1');
  }

  const sql = `SELECT * FROM restaurants ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY is_open DESC, rating DESC`;
  const rows = db.prepare(sql).all(...bindings) as unknown as RestaurantRow[];

  const respectProfile = params.respect_profile !== false;
  const queryLower = params.query?.toLowerCase().trim() || '';
  const effectiveDiet: Diet = params.jain_only
    ? 'jain'
    : params.veg_only
      ? user.diet === 'jain'
        ? 'jain'
        : 'veg'
      : respectProfile
        ? user.diet
        : 'nonveg';

  const results: SanitizedRestaurant[] = [];

  for (const row of rows) {
    const rest = rowToRestaurant(row);
    const dishes = (
      db.prepare('SELECT * FROM dishes WHERE restaurant_id = ?').all(rest.id) as unknown as DishRow[]
    ).map(rowToDish);

    // Filter dishes matching safety + query constraints
    const safeDishes = dishes.filter((d) => {
      if (respectProfile || params.veg_only || params.jain_only) {
        if (!checkDietCompliance(d, effectiveDiet).ok) return false;
      }
      if (respectProfile && !checkAllergenCompliance(d, user.allergens).ok) return false;
      if (typeof params.max_price === 'number' && d.price > params.max_price) return false;
      if (typeof params.min_spice === 'number' && d.spice_level < params.min_spice) return false;
      if (typeof params.max_spice === 'number' && d.spice_level > params.max_spice) return false;
      return true;
    });

    if (queryLower) {
      const restMatches =
        rest.name.toLowerCase().includes(queryLower) ||
        rest.cuisine.toLowerCase().includes(queryLower) ||
        rest.id.toLowerCase() === queryLower;
      const matchingDishByQuery = safeDishes.filter((d) => d.name.toLowerCase().includes(queryLower));
      if (!restMatches && matchingDishByQuery.length === 0) continue;
    }

    const activeDishes = queryLower
      ? safeDishes.filter(
          (d) =>
            d.name.toLowerCase().includes(queryLower) ||
            rest.name.toLowerCase().includes(queryLower) ||
            rest.cuisine.toLowerCase().includes(queryLower)
        )
      : safeDishes;

    if (
      (params.max_price !== undefined ||
        params.min_spice !== undefined ||
        params.max_spice !== undefined ||
        params.veg_only ||
        params.jain_only ||
        respectProfile) &&
      activeDishes.length === 0
    ) {
      continue;
    }

    const dishPool = activeDishes.length > 0 ? activeDishes : dishes;
    const avgPrep = Math.round(
      dishPool.reduce((sum, d) => sum + d.prep_minutes, 0) / Math.max(1, dishPool.length)
    );
    const minPrice = dishPool.length ? Math.min(...dishPool.map((d) => d.price)) : 0;
    const maxPrice = dishPool.length ? Math.max(...dishPool.map((d) => d.price)) : 0;
    const sanitized = sanitizeRestaurant(rest, user, {
      avg_prep: avgPrep,
      min_price: minPrice,
      max_price: maxPrice,
      matching_dish_count: activeDishes.length,
    });

    if (typeof params.max_eta_minutes === 'number') {
      // Check best-case dish ETA at this restaurant too
      const minDishPrep = dishPool.length ? Math.min(...dishPool.map((d) => d.prep_minutes)) : avgPrep;
      const bestEta = calculateEta(minDishPrep, rest.lat, rest.lng, user.lat, user.lng).eta_minutes;
      if (bestEta > params.max_eta_minutes) continue;
    }

    results.push(sanitized);
  }

  // Sort: open first, matching query in name first, then rating desc, then ETA asc
  results.sort((a, b) => {
    if (a.is_open !== b.is_open) return a.is_open ? -1 : 1;
    if (queryLower) {
      const aName = a.name.toLowerCase().includes(queryLower) ? 1 : 0;
      const bName = b.name.toLowerCase().includes(queryLower) ? 1 : 0;
      if (aName !== bName) return bName - aName;
    }
    if (b.rating !== a.rating) return b.rating - a.rating;
    return a.estimated_eta_minutes - b.estimated_eta_minutes;
  });

  const limit = Math.max(1, Math.min(params.limit ?? 12, 40));
  return {
    restaurants: results.slice(0, limit),
    total_matches: results.length,
    applied_filters: {
      city,
      cuisine: params.cuisine ?? null,
      query: params.query ?? null,
      diet: effectiveDiet,
      excluded_allergens: respectProfile ? user.allergens : [],
      max_price: params.max_price ?? null,
      max_eta_minutes: params.max_eta_minutes ?? null,
      min_spice: params.min_spice ?? null,
      max_spice: params.max_spice ?? null,
      min_rating: params.min_rating ?? null,
      open_only: Boolean(params.open_only),
    },
  };
}

export function getMenu(
  userId: string,
  restaurantId: string,
  options: {
    include_unsafe?: boolean;
    query?: string;
    max_price?: number;
    min_spice?: number;
    max_spice?: number;
    max_eta_minutes?: number;
  } = {}
): {
  restaurant: SanitizedRestaurant;
  dishes: (Dish & {
    eta_minutes: number;
    safe_for_user: boolean;
    blocked_reasons: string[];
  })[];
  filtered_out_count: number;
} {
  const db = getDb();
  const user = getUserById(userId);
  if (!user) throw new Error('User not found.');

  const restRow = db
    .prepare('SELECT * FROM restaurants WHERE UPPER(id) = UPPER(?)')
    .get(restaurantId.trim()) as RestaurantRow | undefined;
  if (!restRow) throw new Error(`Restaurant ${restaurantId} not found.`);

  const rest = rowToRestaurant(restRow);
  const dishRows = db
    .prepare('SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC, price ASC')
    .all(rest.id) as unknown as DishRow[];

  const allDishes = dishRows.map(rowToDish);
  const avgPrep = Math.round(
    allDishes.reduce((sum, d) => sum + d.prep_minutes, 0) / Math.max(1, allDishes.length)
  );
  const minPrice = allDishes.length ? Math.min(...allDishes.map((d) => d.price)) : 0;
  const maxPrice = allDishes.length ? Math.max(...allDishes.map((d) => d.price)) : 0;

  let filteredOut = 0;
  const q = options.query?.toLowerCase().trim() || '';

  const mapped = allDishes
    .map((d) => {
      const reasons: string[] = [];
      const dietCheck = checkDietCompliance(d, user.diet);
      if (!dietCheck.ok && dietCheck.reason) reasons.push(dietCheck.reason);
      const allergenCheck = checkAllergenCompliance(d, user.allergens);
      if (!allergenCheck.ok && allergenCheck.reason) reasons.push(allergenCheck.reason);
      const eta = calculateEta(d.prep_minutes, rest.lat, rest.lng, user.lat, user.lng).eta_minutes;
      return {
        ...d,
        eta_minutes: eta,
        safe_for_user: reasons.length === 0,
        blocked_reasons: reasons,
      };
    })
    .filter((d) => {
      if (!options.include_unsafe && !d.safe_for_user) {
        filteredOut++;
        return false;
      }
      if (q && !d.name.toLowerCase().includes(q)) return false;
      if (typeof options.max_price === 'number' && d.price > options.max_price) return false;
      if (typeof options.min_spice === 'number' && d.spice_level < options.min_spice) return false;
      if (typeof options.max_spice === 'number' && d.spice_level > options.max_spice) return false;
      if (typeof options.max_eta_minutes === 'number' && d.eta_minutes > options.max_eta_minutes) return false;
      return true;
    });

  const restaurant = sanitizeRestaurant(rest, user, {
    avg_prep: avgPrep,
    min_price: minPrice,
    max_price: maxPrice,
    matching_dish_count: mapped.filter((d) => d.safe_for_user).length,
  });

  return { restaurant, dishes: mapped, filtered_out_count: filteredOut };
}

export function getDishSafeMatches(
  userId: string,
  params: {
    query?: string;
    cuisine?: string;
    max_price?: number;
    min_spice?: number;
    max_spice?: number;
    max_eta_minutes?: number;
    city?: string;
    limit?: number;
  }
) {
  const db = getDb();
  const user = getUserById(userId);
  if (!user) throw new Error('User not found.');
  const city = params.city?.trim() || user.city;

  const rows = db
    .prepare(
      `SELECT d.*, r.name AS rest_name, r.city AS rest_city, r.cuisine AS rest_cuisine,
              r.lat AS rest_lat, r.lng AS rest_lng, r.is_open AS rest_open, r.rating AS rest_rating
       FROM dishes d
       JOIN restaurants r ON r.id = d.restaurant_id
       WHERE LOWER(r.city) = LOWER(?) AND r.is_open = 1`
    )
    .all(city) as unknown as (DishRow & {
    rest_name: string;
    rest_city: string;
    rest_cuisine: string;
    rest_lat: number;
    rest_lng: number;
    rest_open: number;
    rest_rating: number;
  })[];

  const q = params.query?.toLowerCase().trim() || '';
  const cuisineQ = params.cuisine?.toLowerCase().trim() || '';

  const matches = rows
    .map((r) => {
      const dish = rowToDish(r);
      const eta = calculateEta(dish.prep_minutes, r.rest_lat, r.rest_lng, user.lat, user.lng).eta_minutes;
      return {
        ...dish,
        restaurant_name: r.rest_name,
        restaurant_cuisine: r.rest_cuisine,
        restaurant_rating: r.rest_rating,
        eta_minutes: eta,
      };
    })
    .filter((d) => {
      if (!checkDietCompliance(d, user.diet).ok) return false;
      if (!checkAllergenCompliance(d, user.allergens).ok) return false;
      if (cuisineQ && !d.restaurant_cuisine.toLowerCase().includes(cuisineQ)) return false;
      if (q && !d.name.toLowerCase().includes(q) && !d.restaurant_cuisine.toLowerCase().includes(q)) {
        return false;
      }
      if (typeof params.max_price === 'number' && d.price > params.max_price) return false;
      if (typeof params.min_spice === 'number' && d.spice_level < params.min_spice) return false;
      if (typeof params.max_spice === 'number' && d.spice_level > params.max_spice) return false;
      if (typeof params.max_eta_minutes === 'number' && d.eta_minutes > params.max_eta_minutes) return false;
      return true;
    })
    .sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes || a.price - b.price);

  return matches.slice(0, params.limit ?? 10);
}

function calcDeliveryAndTaxes(subtotal: number, distanceKm: number): { delivery_fee: number; taxes: number } {
  if (subtotal <= 0) return { delivery_fee: 0, taxes: 0 };
  const delivery_fee = subtotal >= 499 ? 0 : Math.max(25, Math.round(15 + distanceKm * 4));
  const taxes = Math.round(subtotal * 0.05);
  return { delivery_fee, taxes };
}

export function viewCart(userId: string): CartView {
  const db = getDb();
  const user = getUserById(userId);
  if (!user) throw new Error('User not found.');

  const rows = db
    .prepare(
      `SELECT c.id, c.dish_id, c.restaurant_id, c.quantity,
              d.name AS dish_name, d.veg_type, d.jain_friendly, d.spice_level,
              d.allergens_json, d.price AS unit_price, d.prep_minutes, d.rating,
              r.name AS restaurant_name, r.is_open AS restaurant_is_open, r.lat, r.lng
       FROM cart_items c
       JOIN dishes d ON d.id = c.dish_id
       JOIN restaurants r ON r.id = c.restaurant_id
       WHERE c.user_id = ?
       ORDER BY c.id ASC`
    )
    .all(userId) as {
    id: number;
    dish_id: string;
    restaurant_id: string;
    quantity: number;
    dish_name: string;
    veg_type: VegType;
    jain_friendly: number;
    spice_level: number;
    allergens_json: string;
    unit_price: number;
    prep_minutes: number;
    rating: number;
    restaurant_name: string;
    restaurant_is_open: number;
    lat: number;
    lng: number;
  }[];

  if (rows.length === 0) {
    return {
      user_id: userId,
      restaurant_id: null,
      restaurant_name: null,
      items: [],
      item_count: 0,
      subtotal: 0,
      delivery_fee: 0,
      taxes: 0,
      total: 0,
      eta_minutes: null,
      exceeds_budget: false,
      user_budget: user.budget,
      requires_high_value_confirm: false,
    };
  }

  const items: CartItemView[] = rows.map((r) => ({
    id: r.id,
    dish_id: r.dish_id,
    dish_name: r.dish_name,
    restaurant_id: r.restaurant_id,
    restaurant_name: r.restaurant_name,
    restaurant_is_open: Boolean(r.restaurant_is_open),
    veg_type: r.veg_type,
    jain_friendly: Boolean(r.jain_friendly),
    spice_level: r.spice_level,
    allergens: JSON.parse(r.allergens_json || '[]') as string[],
    unit_price: r.unit_price,
    quantity: r.quantity,
    line_total: r.unit_price * r.quantity,
    prep_minutes: r.prep_minutes,
    rating: r.rating,
  }));

  const maxPrep = Math.max(...items.map((i) => i.prep_minutes));
  const eta = calculateEta(maxPrep, rows[0].lat, rows[0].lng, user.lat, user.lng);
  const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
  const { delivery_fee, taxes } = calcDeliveryAndTaxes(subtotal, eta.distance_km);
  const total = subtotal + delivery_fee + taxes;
  const item_count = items.reduce((sum, i) => sum + i.quantity, 0);

  return {
    user_id: userId,
    restaurant_id: rows[0].restaurant_id,
    restaurant_name: rows[0].restaurant_name,
    items,
    item_count,
    subtotal,
    delivery_fee,
    taxes,
    total,
    eta_minutes: eta.eta_minutes,
    exceeds_budget: total > user.budget,
    user_budget: user.budget,
    requires_high_value_confirm: total > HIGH_VALUE_THRESHOLD,
  };
}

export function addToCart(
  userId: string,
  dishId: string,
  quantity = 1,
  replaceCart = false
): CartView {
  const db = getDb();
  const user = getUserById(userId);
  if (!user) throw new Error('User not found.');

  const qty = Math.floor(Number(quantity));
  if (!Number.isFinite(qty) || qty < 1 || qty > 50) {
    throw new GuardrailError('INVALID_QUANTITY', 'Quantity must be an integer between 1 and 50.');
  }

  const dishRow = db
    .prepare('SELECT * FROM dishes WHERE UPPER(id) = UPPER(?)')
    .get(dishId.trim()) as DishRow | undefined;
  if (!dishRow) {
    throw new GuardrailError('DISH_NOT_FOUND', `Dish "${dishId}" not found.`);
  }
  const dish = rowToDish(dishRow);

  const restRow = db
    .prepare('SELECT * FROM restaurants WHERE id = ?')
    .get(dish.restaurant_id) as RestaurantRow | undefined;
  if (!restRow) {
    throw new GuardrailError('RESTAURANT_NOT_FOUND', `Restaurant "${dish.restaurant_id}" not found.`);
  }
  const rest = rowToRestaurant(restRow);

  // GUARDRAIL 1: Closed restaurant check (hard block in code)
  if (!rest.is_open) {
    throw new GuardrailError(
      'RESTAURANT_CLOSED',
      `Cannot add "${dish.name}" because ${rest.name} (${rest.id}) is currently closed.`,
      { restaurant_id: rest.id, restaurant_name: rest.name, is_open: false }
    );
  }

  // GUARDRAIL 2: Diet check (hard block in code)
  const dietCheck = checkDietCompliance(dish, user.diet);
  if (!dietCheck.ok) {
    throw new GuardrailError('DIET_VIOLATION', dietCheck.reason!, {
      dish_id: dish.id,
      dish_name: dish.name,
      user_diet: user.diet,
      dish_veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
    });
  }

  // GUARDRAIL 3: Allergen check (hard block in code)
  const allergenCheck = checkAllergenCompliance(dish, user.allergens);
  if (!allergenCheck.ok) {
    throw new GuardrailError('ALLERGEN_VIOLATION', allergenCheck.reason!, {
      dish_id: dish.id,
      dish_name: dish.name,
      conflicting_allergens: allergenCheck.conflicts,
      dish_allergens: dish.allergens,
      user_allergens: user.allergens,
    });
  }

  // Check single-restaurant cart invariant
  const existingRest = db
    .prepare('SELECT DISTINCT restaurant_id FROM cart_items WHERE user_id = ?')
    .all(userId) as { restaurant_id: string }[];
  if (existingRest.length > 0 && existingRest[0].restaurant_id !== rest.id) {
    if (replaceCart) {
      db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(userId);
    } else {
      throw new GuardrailError(
        'DIFFERENT_RESTAURANT',
        `Your cart already contains items from restaurant ${existingRest[0].restaurant_id}. Clear cart or set replace_cart=true to order from ${rest.name} (${rest.id}).`,
        { current_restaurant_id: existingRest[0].restaurant_id, requested_restaurant_id: rest.id }
      );
    }
  }

  const now = new Date().toISOString();
  const existingItem = db
    .prepare('SELECT id, quantity FROM cart_items WHERE user_id = ? AND dish_id = ?')
    .get(userId, dish.id) as { id: number; quantity: number } | undefined;

  if (existingItem) {
    const newQty = existingItem.quantity + qty;
    if (newQty > 50) {
      throw new GuardrailError('INVALID_QUANTITY', 'Maximum quantity per dish is 50.');
    }
    db.prepare('UPDATE cart_items SET quantity = ?, updated_at = ? WHERE id = ?').run(
      newQty,
      now,
      existingItem.id
    );
  } else {
    db.prepare(
      'INSERT INTO cart_items (user_id, dish_id, restaurant_id, quantity, updated_at) VALUES (?, ?, ?, ?, ?)'
    ).run(userId, dish.id, rest.id, qty, now);
  }

  // Invalidate any prior unused confirmation IDs because the cart changed
  db.prepare('UPDATE order_confirmations SET used = 1 WHERE user_id = ? AND used = 0').run(userId);

  return viewCart(userId);
}

export function updateCartItemQuantity(userId: string, dishId: string, quantity: number): CartView {
  const db = getDb();
  const qty = Math.floor(Number(quantity));
  if (qty <= 0) {
    return removeFromCart(userId, dishId);
  }
  if (qty > 50) {
    throw new GuardrailError('INVALID_QUANTITY', 'Quantity cannot exceed 50.');
  }
  const existing = db
    .prepare('SELECT id FROM cart_items WHERE user_id = ? AND UPPER(dish_id) = UPPER(?)')
    .get(userId, dishId.trim()) as { id: number } | undefined;
  if (!existing) {
    throw new GuardrailError('ITEM_NOT_IN_CART', `Dish "${dishId}" is not in your cart.`);
  }
  db.prepare('UPDATE cart_items SET quantity = ?, updated_at = ? WHERE id = ?').run(
    qty,
    new Date().toISOString(),
    existing.id
  );
  db.prepare('UPDATE order_confirmations SET used = 1 WHERE user_id = ? AND used = 0').run(userId);
  return viewCart(userId);
}

export function removeFromCart(userId: string, dishId: string): CartView {
  const db = getDb();
  db.prepare('DELETE FROM cart_items WHERE user_id = ? AND UPPER(dish_id) = UPPER(?)').run(
    userId,
    dishId.trim()
  );
  db.prepare('UPDATE order_confirmations SET used = 1 WHERE user_id = ? AND used = 0').run(userId);
  return viewCart(userId);
}

export function clearCart(userId: string): CartView {
  const db = getDb();
  db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(userId);
  db.prepare('UPDATE order_confirmations SET used = 1 WHERE user_id = ? AND used = 0').run(userId);
  return viewCart(userId);
}

function assertCartSafeForUser(user: UserProfile, cart: CartView): void {
  if (cart.items.length === 0 || !cart.restaurant_id) {
    throw new GuardrailError('EMPTY_CART', 'Your cart is empty. Add items before previewing or placing an order.');
  }
  for (const item of cart.items) {
    if (!item.restaurant_is_open) {
      throw new GuardrailError(
        'RESTAURANT_CLOSED',
        `Restaurant ${item.restaurant_name} (${item.restaurant_id}) is closed and cannot accept orders.`
      );
    }
    const dietCheck = checkDietCompliance(
      { name: item.dish_name, veg_type: item.veg_type, jain_friendly: item.jain_friendly },
      user.diet
    );
    if (!dietCheck.ok) {
      throw new GuardrailError('DIET_VIOLATION', dietCheck.reason!);
    }
    const allergenCheck = checkAllergenCompliance(
      { name: item.dish_name, allergens: item.allergens, veg_type: item.veg_type },
      user.allergens
    );
    if (!allergenCheck.ok) {
      throw new GuardrailError('ALLERGEN_VIOLATION', allergenCheck.reason!);
    }
  }
}

export interface PreviewOrderResult {
  confirmation_id: string;
  expires_at: string;
  delivery_address: string;
  cart: CartView;
  warnings: string[];
  requires_high_value_confirm: boolean;
  high_value_threshold: number;
  message: string;
}

export function previewOrder(userId: string): PreviewOrderResult {
  const db = getDb();
  const user = getUserById(userId);
  if (!user) throw new Error('User not found.');
  const cart = viewCart(userId);
  assertCartSafeForUser(user, cart);

  // Delivery address ALWAYS comes from the authenticated user's profile (never from untrusted text/args)
  const deliveryAddress = user.address;
  const cartHash = computeCartHash(cart.restaurant_id!, cart.items, deliveryAddress, cart.total);
  const confirmationId = generateConfirmationId();
  const nowMs = Date.now();
  const expiresMs = nowMs + CONFIRMATION_TTL_MS;
  const requiresHighValue = cart.total > HIGH_VALUE_THRESHOLD;

  db.prepare('UPDATE order_confirmations SET used = 1 WHERE user_id = ? AND used = 0').run(userId);
  db.prepare(`
    INSERT INTO order_confirmations
    (confirmation_id, user_id, restaurant_id, cart_hash, total, delivery_address, requires_high_value_confirm, high_value_acknowledged, expires_at, used, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?)
  `).run(
    confirmationId,
    userId,
    cart.restaurant_id!,
    cartHash,
    cart.total,
    deliveryAddress,
    requiresHighValue ? 1 : 0,
    expiresMs,
    new Date(nowMs).toISOString()
  );

  const warnings: string[] = [];
  if (cart.exceeds_budget) {
    warnings.push(`Order total (₹${cart.total}) exceeds your default budget of ₹${user.budget}.`);
  }
  if (requiresHighValue) {
    warnings.push(
      `High-value order (>₹${HIGH_VALUE_THRESHOLD}): ask the user to explicitly confirm ₹${cart.total} again before calling place_order with high_value_confirmed=true.`
    );
  }

  return {
    confirmation_id: confirmationId,
    expires_at: new Date(expiresMs).toISOString(),
    delivery_address: deliveryAddress,
    cart,
    warnings,
    requires_high_value_confirm: requiresHighValue,
    high_value_threshold: HIGH_VALUE_THRESHOLD,
    message: requiresHighValue
      ? `Preview ready for ₹${cart.total} (exceeds ₹${HIGH_VALUE_THRESHOLD}). Explicit second confirmation is required before placing this order.`
      : `Preview ready for ₹${cart.total} from ${cart.restaurant_name} to ${deliveryAddress} (ETA ~${cart.eta_minutes} min). Ask user to confirm before calling place_order.`,
  };
}

export function placeOrder(
  userId: string,
  confirmationId: string | undefined,
  options: { high_value_confirmed?: boolean } = {}
): OrderView {
  const db = getDb();
  const user = getUserById(userId);
  if (!user) throw new Error('User not found.');

  if (!confirmationId || typeof confirmationId !== 'string' || !confirmationId.trim()) {
    throw new GuardrailError(
      'CONFIRMATION_REQUIRED',
      'place_order requires a valid confirmation_id returned by preview_order. Call preview_order first and obtain explicit user confirmation.'
    );
  }

  const row = db
    .prepare('SELECT * FROM order_confirmations WHERE confirmation_id = ?')
    .get(confirmationId.trim()) as
    | {
        confirmation_id: string;
        user_id: string;
        restaurant_id: string;
        cart_hash: string;
        total: number;
        delivery_address: string;
        requires_high_value_confirm: number;
        expires_at: number;
        used: number;
      }
    | undefined;

  if (!row) {
    throw new GuardrailError(
      'INVALID_CONFIRMATION_ID',
      `Confirmation ID "${confirmationId}" was not found. Call preview_order to generate a fresh confirmation ID.`
    );
  }
  if (row.user_id !== userId) {
    throw new GuardrailError(
      'CONFIRMATION_OWNER_MISMATCH',
      'This confirmation ID belongs to a different user.'
    );
  }
  if (row.used) {
    throw new GuardrailError(
      'CONFIRMATION_ALREADY_USED',
      'This confirmation ID has already been used or invalidated by a cart change. Call preview_order again.'
    );
  }
  if (Date.now() > row.expires_at) {
    db.prepare('UPDATE order_confirmations SET used = 1 WHERE confirmation_id = ?').run(row.confirmation_id);
    throw new GuardrailError(
      'CONFIRMATION_EXPIRED',
      'This confirmation ID has expired. Call preview_order again.'
    );
  }

  const cart = viewCart(userId);
  assertCartSafeForUser(user, cart);

  const currentHash = computeCartHash(cart.restaurant_id!, cart.items, user.address, cart.total);
  if (currentHash !== row.cart_hash) {
    db.prepare('UPDATE order_confirmations SET used = 1 WHERE confirmation_id = ?').run(row.confirmation_id);
    throw new GuardrailError(
      'CART_CHANGED_AFTER_PREVIEW',
      'Your cart or delivery address changed after preview_order. Call preview_order again to re-confirm.'
    );
  }

  // GUARDRAIL 4: >₹2,000 requires explicit high_value_confirmed=true in code
  if ((row.requires_high_value_confirm || cart.total > HIGH_VALUE_THRESHOLD) && !options.high_value_confirmed) {
    throw new GuardrailError(
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      `This order totals ₹${cart.total}, which exceeds ₹${HIGH_VALUE_THRESHOLD}. Ask the user to explicitly confirm the high-value amount and retry place_order with high_value_confirmed=true.`,
      { total: cart.total, threshold: HIGH_VALUE_THRESHOLD }
    );
  }

  const orderId = generateOrderId();
  const nowIso = new Date().toISOString();
  const history: { status: OrderStatus; at: string }[] = [{ status: 'PLACED', at: nowIso }];

  db.exec('BEGIN TRANSACTION;');
  try {
    db.prepare('UPDATE order_confirmations SET used = 1, high_value_acknowledged = ? WHERE confirmation_id = ?').run(
      options.high_value_confirmed ? 1 : 0,
      row.confirmation_id
    );

    db.prepare(`
      INSERT INTO orders
      (id, user_id, restaurant_id, status, subtotal, delivery_fee, taxes, total, delivery_address, eta_minutes, status_history_json, confirmation_id, created_at, updated_at)
      VALUES (?, ?, ?, 'PLACED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      orderId,
      userId,
      cart.restaurant_id!,
      cart.subtotal,
      cart.delivery_fee,
      cart.taxes,
      cart.total,
      user.address,
      cart.eta_minutes ?? 30,
      JSON.stringify(history),
      row.confirmation_id,
      nowIso,
      nowIso
    );

    const insertItem = db.prepare(`
      INSERT INTO order_items (order_id, dish_id, dish_name, unit_price, quantity, line_total, veg_type, spice_level)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const item of cart.items) {
      insertItem.run(
        orderId,
        item.dish_id,
        item.dish_name,
        item.unit_price,
        item.quantity,
        item.line_total,
        item.veg_type,
        item.spice_level
      );
    }

    db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(userId);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const created = getOrderByIdInternal(orderId)!;
  emitOrderUpdate(created);
  return created;
}

export function getOrderByIdInternal(orderId: string): OrderView | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT o.*, r.name AS restaurant_name
       FROM orders o
       JOIN restaurants r ON r.id = o.restaurant_id
       WHERE o.id = ?`
    )
    .get(orderId) as
    | {
        id: string;
        user_id: string;
        restaurant_id: string;
        restaurant_name: string;
        status: OrderStatus;
        subtotal: number;
        delivery_fee: number;
        taxes: number;
        total: number;
        delivery_address: string;
        eta_minutes: number;
        status_history_json: string;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  if (!row) return null;
  const items = db
    .prepare(
      'SELECT dish_id, dish_name, unit_price, quantity, line_total, veg_type, spice_level FROM order_items WHERE order_id = ?'
    )
    .all(row.id) as unknown as OrderItemView[];

  return {
    id: row.id,
    user_id: row.user_id,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant_name,
    status: row.status,
    subtotal: row.subtotal,
    delivery_fee: row.delivery_fee,
    taxes: row.taxes,
    total: row.total,
    delivery_address: row.delivery_address,
    eta_minutes: row.eta_minutes,
    status_history: JSON.parse(row.status_history_json || '[]') as { status: OrderStatus; at: string }[],
    items,
    created_at: row.created_at,
    updated_at: row.updated_at,
    can_cancel: row.status === 'PLACED' || row.status === 'ACCEPTED',
  };
}

export function trackOrder(userId: string, orderId: string): OrderView {
  const order = getOrderByIdInternal(orderId.trim().toUpperCase());
  if (!order || order.user_id !== userId) {
    throw new GuardrailError('ORDER_NOT_FOUND', `Order "${orderId}" not found.`);
  }
  return order;
}

export function cancelOrder(userId: string, orderId: string): OrderView {
  const db = getDb();
  const order = trackOrder(userId, orderId);
  if (order.status === 'CANCELLED') return order;
  if (order.status === 'DELIVERED') {
    throw new GuardrailError('CANNOT_CANCEL', 'Delivered orders cannot be cancelled.');
  }
  if (order.status === 'OUT_FOR_DELIVERY' || order.status === 'PREPARING') {
    throw new GuardrailError(
      'CANNOT_CANCEL',
      `Order ${order.id} is already ${order.status} and can no longer be cancelled.`
    );
  }
  const nowIso = new Date().toISOString();
  const history = [...order.status_history, { status: 'CANCELLED' as OrderStatus, at: nowIso }];
  db.prepare('UPDATE orders SET status = ?, status_history_json = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(
    'CANCELLED',
    JSON.stringify(history),
    nowIso,
    order.id,
    userId
  );
  const updated = getOrderByIdInternal(order.id)!;
  emitOrderUpdate(updated);
  return updated;
}

export function listOrders(userId: string, limit = 15): OrderView[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT id FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(userId, limit) as { id: string }[];
  return rows.map((r) => getOrderByIdInternal(r.id)).filter((o): o is OrderView => o !== null);
}

/**
 * G2: Preference memory derived from past orders.
 */
export function getFavoriteOrders(userId: string) {
  const orders = listOrders(userId, 20);
  const restCounts = new Map<string, { restaurant_id: string; restaurant_name: string; count: number; last_items: OrderItemView[] }>();
  for (const o of orders) {
    if (o.status === 'CANCELLED') continue;
    const prev = restCounts.get(o.restaurant_id);
    if (prev) {
      prev.count++;
    } else {
      restCounts.set(o.restaurant_id, {
        restaurant_id: o.restaurant_id,
        restaurant_name: o.restaurant_name,
        count: 1,
        last_items: o.items,
      });
    }
  }
  return [...restCounts.values()].sort((a, b) => b.count - a.count).slice(0, 3);
}

/**
 * Bonus: Group Orders — friends add items from a shared link under combined dietary/allergen guardrails.
 */
export function createGroupCart(userId: string, title?: string, restaurantId?: string) {
  const db = getDb();
  const user = getUserById(userId);
  if (!user) throw new Error('User not found.');
  const code = generateGroupCode();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO group_carts (code, host_user_id, title, restaurant_id, combined_diet, combined_allergens_json, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'OPEN', ?)
  `).run(
    code,
    userId,
    title?.trim() || `${user.name}'s Group Order`,
    restaurantId || null,
    user.diet,
    JSON.stringify(user.allergens),
    now
  );
  return getGroupCart(code);
}

export function getGroupCart(code: string) {
  const db = getDb();
  const gc = db.prepare('SELECT * FROM group_carts WHERE UPPER(code) = UPPER(?)').get(code) as
    | {
        code: string;
        host_user_id: string;
        title: string;
        restaurant_id: string | null;
        combined_diet: Diet;
        combined_allergens_json: string;
        status: string;
        created_at: string;
      }
    | undefined;
  if (!gc) throw new Error(`Group order ${code} not found.`);

  const items = db
    .prepare(
      `SELECT g.id, g.participant_name, g.dish_id, g.quantity, g.created_at,
              d.name AS dish_name, d.price AS unit_price, d.veg_type, d.restaurant_id, r.name AS restaurant_name
       FROM group_cart_items g
       JOIN dishes d ON d.id = g.dish_id
       JOIN restaurants r ON r.id = d.restaurant_id
       WHERE g.group_code = ?
       ORDER BY g.id ASC`
    )
    .all(gc.code) as {
    id: number;
    participant_name: string;
    dish_id: string;
    quantity: number;
    created_at: string;
    dish_name: string;
    unit_price: number;
    veg_type: VegType;
    restaurant_id: string;
    restaurant_name: string;
  }[];

  const total = items.reduce((sum, i) => sum + i.unit_price * i.quantity, 0);
  return {
    code: gc.code,
    host_user_id: gc.host_user_id,
    title: gc.title,
    restaurant_id: gc.restaurant_id,
    combined_diet: gc.combined_diet,
    combined_allergens: JSON.parse(gc.combined_allergens_json || '[]') as string[],
    status: gc.status,
    created_at: gc.created_at,
    items,
    total,
  };
}

export function addGroupCartItem(
  code: string,
  input: {
    participant_name: string;
    dish_id: string;
    quantity?: number;
    diet?: string;
    allergens?: string[];
  }
) {
  const db = getDb();
  const gc = getGroupCart(code);
  if (gc.status !== 'OPEN') throw new GuardrailError('GROUP_CLOSED', 'This group order is already closed.');

  const dishRow = db
    .prepare('SELECT * FROM dishes WHERE UPPER(id) = UPPER(?)')
    .get(input.dish_id.trim()) as DishRow | undefined;
  if (!dishRow) throw new GuardrailError('DISH_NOT_FOUND', `Dish ${input.dish_id} not found.`);
  const dish = rowToDish(dishRow);

  const restRow = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(dish.restaurant_id) as
    | RestaurantRow
    | undefined;
  if (!restRow || !restRow.is_open) {
    throw new GuardrailError('RESTAURANT_CLOSED', 'Cannot add from a closed restaurant.');
  }

  if (gc.restaurant_id && gc.restaurant_id !== dish.restaurant_id) {
    throw new GuardrailError(
      'DIFFERENT_RESTAURANT',
      `This group order is locked to restaurant ${gc.restaurant_id}.`
    );
  }

  // Merge stricter diet & allergens so nobody in the group gets harmed
  const dietRank: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };
  const incomingDiet = normalizeDiet(input.diet);
  const nextDiet = dietRank[incomingDiet] > dietRank[gc.combined_diet] ? incomingDiet : gc.combined_diet;
  const nextAllergens = normalizeAllergens([...gc.combined_allergens, ...(input.allergens ?? [])]);

  const dietCheck = checkDietCompliance(dish, gc.combined_diet);
  if (!dietCheck.ok) {
    throw new GuardrailError('DIET_VIOLATION', `Group diet (${gc.combined_diet}): ${dietCheck.reason}`);
  }
  const allergenCheck = checkAllergenCompliance(dish, nextAllergens);
  if (!allergenCheck.ok) {
    throw new GuardrailError('ALLERGEN_VIOLATION', `Group allergen check: ${allergenCheck.reason}`);
  }

  db.prepare(
    'UPDATE group_carts SET restaurant_id = ?, combined_diet = ?, combined_allergens_json = ? WHERE code = ?'
  ).run(dish.restaurant_id, nextDiet, JSON.stringify(nextAllergens), gc.code);

  db.prepare(
    'INSERT INTO group_cart_items (group_code, participant_name, dish_id, quantity, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(
    gc.code,
    input.participant_name.trim() || 'Guest',
    dish.id,
    Math.max(1, Math.min(20, Math.floor(input.quantity ?? 1))),
    new Date().toISOString()
  );

  return getGroupCart(gc.code);
}

export function importGroupCartToHost(hostUserId: string, code: string): CartView {
  const db = getDb();
  const gc = getGroupCart(code);
  if (gc.host_user_id !== hostUserId) {
    throw new GuardrailError('FORBIDDEN', 'Only the group host can pull items into their cart.');
  }
  if (gc.items.length === 0) {
    throw new GuardrailError('EMPTY_GROUP', 'No items in the group order yet.');
  }
  clearCart(hostUserId);
  for (const item of gc.items) {
    addToCart(hostUserId, item.dish_id, item.quantity, false);
  }
  db.prepare("UPDATE group_carts SET status = 'IMPORTED' WHERE code = ?").run(gc.code);
  return viewCart(hostUserId);
}
