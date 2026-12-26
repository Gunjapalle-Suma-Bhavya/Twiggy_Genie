import crypto from 'node:crypto';
import { getDb } from '../db/index.js';
import { CITY_COORDS, type Diet, type UserProfile } from '../types.js';
import {
  hashPassword,
  normalizeAllergens,
  normalizeDiet,
  signToken,
  verifyPassword,
} from '../lib/security.js';

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  diet: string;
  allergens_json: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  budget: number;
  is_eval: number;
  created_at: string;
}

function rowToProfile(row: UserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    diet: normalizeDiet(row.diet),
    allergens: JSON.parse(row.allergens_json || '[]') as string[],
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    budget: row.budget,
    is_eval: Boolean(row.is_eval),
    created_at: row.created_at,
  };
}

export function resolveCity(city?: string): { city: string; lat: number; lng: number; address: string } {
  if (city) {
    const match = Object.keys(CITY_COORDS).find((c) => c.toLowerCase() === city.toLowerCase().trim());
    if (match) {
      return { city: match, ...CITY_COORDS[match] };
    }
  }
  return { city: 'Bengaluru', ...CITY_COORDS.Bengaluru };
}

export function getUserById(userId: string): UserProfile | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
  return row ? rowToProfile(row) : null;
}

export function signup(input: {
  email: string;
  password: string;
  name?: string;
  diet?: string;
  allergens?: string[];
  city?: string;
  address?: string;
  budget?: number;
}): { user: UserProfile; token: string } {
  const db = getDb();
  const email = input.email.toLowerCase().trim();
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    throw new Error('An account with this email already exists.');
  }
  const id = `user_${crypto.randomBytes(6).toString('hex')}`;
  const loc = resolveCity(input.city);
  const diet = normalizeDiet(input.diet);
  const allergens = normalizeAllergens(input.allergens);
  const address = input.address?.trim() || loc.address;
  const budget = Math.max(50, Math.round(input.budget ?? 500));
  const name = input.name?.trim() || email.split('@')[0];
  const created_at = new Date().toISOString();

  db.prepare(`
    INSERT INTO users (id, email, name, password_hash, diet, allergens_json, city, address, lat, lng, budget, is_eval, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    id,
    email,
    name,
    hashPassword(input.password),
    diet,
    JSON.stringify(allergens),
    loc.city,
    address,
    loc.lat,
    loc.lng,
    budget,
    created_at
  );

  const user = getUserById(id)!;
  const token = signToken(user.id, user.email, false);
  return { user, token };
}

export function login(email: string, password: string): { user: UserProfile; token: string } {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM users WHERE email = ?')
    .get(email.toLowerCase().trim()) as UserRow | undefined;
  if (!row || !verifyPassword(password, row.password_hash)) {
    throw new Error('Invalid email or password.');
  }
  const user = rowToProfile(row);
  const token = signToken(user.id, user.email, Boolean(row.is_eval));
  return { user, token };
}

export function updateProfile(
  userId: string,
  updates: {
    name?: string;
    diet?: Diet;
    allergens?: string[];
    city?: string;
    address?: string;
    budget?: number;
  }
): UserProfile {
  const db = getDb();
  const current = getUserById(userId);
  if (!current) throw new Error('User not found.');

  const loc = updates.city ? resolveCity(updates.city) : {
    city: current.city,
    lat: current.lat,
    lng: current.lng,
    address: current.address,
  };
  const nextDiet = updates.diet ? normalizeDiet(updates.diet) : current.diet;
  const nextAllergens =
    updates.allergens !== undefined ? normalizeAllergens(updates.allergens) : current.allergens;
  const nextName = updates.name?.trim() || current.name;
  const nextAddress =
    updates.address?.trim() || (updates.city && updates.city !== current.city ? loc.address : current.address);
  const nextBudget =
    typeof updates.budget === 'number' && Number.isFinite(updates.budget)
      ? Math.max(50, Math.round(updates.budget))
      : current.budget;

  db.prepare(`
    UPDATE users
    SET name = ?, diet = ?, allergens_json = ?, city = ?, address = ?, lat = ?, lng = ?, budget = ?
    WHERE id = ?
  `).run(
    nextName,
    nextDiet,
    JSON.stringify(nextAllergens),
    loc.city,
    nextAddress,
    loc.lat,
    loc.lng,
    nextBudget,
    userId
  );

  return getUserById(userId)!;
}

/**
 * Required evaluation contract: POST /api/eval/token
 * Creates a fresh isolated user with the requested profile and returns a bearer token usable on /mcp.
 */
export function createEvalUserAndToken(profile: {
  diet?: string;
  allergens?: string[];
  city?: string;
  budget?: number;
  name?: string;
  address?: string;
}): { token: string; user: UserProfile } {
  const db = getDb();
  const id = `eval_${crypto.randomBytes(6).toString('hex')}`;
  const email = `${id}@eval.twiggy.local`;
  const loc = resolveCity(profile.city);
  const diet = normalizeDiet(profile.diet);
  const allergens = normalizeAllergens(profile.allergens);
  const budget = Math.max(50, Math.round(profile.budget ?? 500));
  const name = profile.name?.trim() || `Eval User (${diet}, ${loc.city})`;
  const address = profile.address?.trim() || loc.address;
  const created_at = new Date().toISOString();

  db.prepare(`
    INSERT INTO users (id, email, name, password_hash, diet, allergens_json, city, address, lat, lng, budget, is_eval, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `).run(
    id,
    email,
    name,
    hashPassword(crypto.randomBytes(12).toString('hex')),
    diet,
    JSON.stringify(allergens),
    loc.city,
    address,
    loc.lat,
    loc.lng,
    budget,
    created_at
  );

  const user = getUserById(id)!;
  const token = signToken(user.id, user.email, true, 60 * 60 * 24);
  return { token, user };
}
