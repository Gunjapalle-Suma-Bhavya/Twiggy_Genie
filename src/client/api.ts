export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  diet: Diet;
  allergens: string[];
  city: string;
  address: string;
  lat: number;
  lng: number;
  budget: number;
}

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  distance_km: number;
  estimated_eta_minutes: number;
  min_price: number;
  max_price: number;
  matching_dish_count: number;
  injection_detected: boolean;
  untrusted_data_warning?: string;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
  eta_minutes: number;
  safe_for_user?: boolean;
  blocked_reasons?: string[];
}

export interface CartItem {
  id: number;
  dish_id: string;
  dish_name: string;
  restaurant_id: string;
  restaurant_name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
}

export interface Cart {
  user_id: string;
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: CartItem[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  eta_minutes: number | null;
  exceeds_budget: boolean;
  user_budget: number;
  requires_high_value_confirm: boolean;
}

export interface Order {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  status: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  status_history: { status: string; at: string }[];
  items: {
    dish_id: string;
    dish_name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
    veg_type: string;
    spice_level: number;
  }[];
  created_at: string;
  can_cancel: boolean;
}

export interface ToolTrace {
  tool: string;
  args: Record<string, unknown>;
  result: unknown;
  blocked?: boolean;
  duration_ms: number;
}

export interface RestaurantOption {
  index: number;
  dish_id: string;
  dish_name: string;
  restaurant_id: string;
  restaurant_name: string;
  price: number;
  rating: number;
  eta_minutes: number;
  spice_level: number;
  veg_type: string;
  jain_friendly?: boolean;
  quantity: number;
}

export interface ChatMessage {
  id?: number;
  role: 'user' | 'assistant';
  content: string;
  tool_trace?: ToolTrace[];
  pending_confirmation_id?: string | null;
  requires_high_value_confirm?: boolean;
  options?: RestaurantOption[];
  created_at?: string;
}

export interface FavoriteOrder {
  restaurant_id: string;
  restaurant_name: string;
  count: number;
  last_items: { dish_id: string; dish_name: string; quantity: number }[];
}

export interface GroupCart {
  code: string;
  host_user_id: string;
  title: string;
  restaurant_id: string | null;
  combined_diet: Diet;
  combined_allergens: string[];
  status: string;
  items: {
    id: number;
    participant_name: string;
    dish_id: string;
    dish_name: string;
    quantity: number;
    unit_price: number;
    veg_type: string;
    restaurant_name: string;
  }[];
  total: number;
}

export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
export const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'];
export const CUISINES = [
  'All',
  'South Indian',
  'North Indian',
  'Biryani',
  'Chinese',
  'Street Food',
  'Healthy',
  'Desserts',
  'Seafood',
];

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const resp = await fetch(path, { ...options, headers });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${resp.status})`);
  }
  return data as T;
}
