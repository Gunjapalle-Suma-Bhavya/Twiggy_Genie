# Twiggy Genie — Architecture

## 1. High-Level System Diagram

```mermaid
flowchart LR
  subgraph Clients["AI & Web Clients"]
    Web["Genie Web App (React + Vite + Tailwind)"]
    Ext["External MCP Clients (Claude Desktop, Cursor, Inspector)"]
    Eval["Automated Grader / scripts/eval.ts"]
  end

  subgraph Server["Twiggy Unified Server (Express + Node 22+)"]
    Auth["Auth & Eval Token API (/api/auth/*, /api/eval/token)"]
    Genie["Genie Agent (/api/chat, /api/chat/stream SSE)"]
    MCP["Remote MCP Server (/mcp Streamable HTTP)"]
    REST["Commerce & Group API (/api/*)"]
    Sim["Order Status Simulator (SSE orderEvents)"]
    Guard["Code Guardrails (Diet, Allergens, Closed, Injection Sanitizer, Confirm ID)"]
    DB[("SQLite (node:sqlite WAL)")]
  end

  Web -->|SSE + REST| Genie
  Web -->|REST + SSE| REST
  Genie -->|Official MCP Client + Bearer Token| MCP
  Ext -->|Streamable HTTP + Bearer Token| MCP
  Eval -->|POST /api/eval/token| Auth
  Eval -->|MCP /mcp or /api/chat| MCP

  MCP --> Guard
  REST --> Guard
  Auth --> DB
  Guard --> DB
  Sim --> DB
  Sim -->|order_update SSE| Web
```

Key architectural guarantee: **Genie never accesses the database directly to mutate carts or orders.** It connects to `http://127.0.0.1:<PORT>/mcp` with the user's Bearer token through the official `@modelcontextprotocol/sdk` `Client`, so the web agent and external MCP clients execute the exact same auth, schemas, and guardrails.

---

## 2. Database Schema

All tables live in `src/server/db/index.ts` (SQLite WAL mode with `PRAGMA foreign_keys = ON`):

- `users`: `id`, `email`, `name`, `password_hash` (scrypt), `diet`, `allergens_json`, `city`, `address`, `lat`, `lng`, `budget`, `is_eval`, `created_at`
- `restaurants`: exact dataset IDs `R001`–`R120`, location (`lat`, `lng`), `rating`, `open_hours`, `is_open`, `price_band`, `description`
- `dishes`: exact dataset IDs `D0001`–`D3000`, `restaurant_id`, `veg_type`, `jain_friendly`, `spice_level` (`0`–`5`), `allergens_json`, `price`, `prep_minutes`, `rating`
- `cart_items`: scoped strictly by `user_id` + single-restaurant invariant
- `order_confirmations`: `confirmation_id`, `user_id`, `restaurant_id`, `cart_hash` (SHA-256), `total`, `delivery_address`, `requires_high_value_confirm`, `high_value_acknowledged`, `expires_at`, `used`
- `orders` & `order_items`: immutable snapshot of placed order, `status_history_json`, `confirmation_id`
- `group_carts` & `group_cart_items`: shareable group ordering with merged strictest diet & union of allergens
- `chat_messages`: persisted multi-turn conversation history and tool-call traces per user

---

## 3. Confirmation ID Security Flow

```mermaid
sequenceDiagram
  participant U as User / AI Client
  participant M as MCP Server (/mcp)
  participant G as Guardrails Engine
  participant D as SQLite DB

  U->>M: add_to_cart(dish_id, qty)
  M->>G: Check open, diet, allergens
  G-->>M: OK (invalidates prior unused confirmation IDs)
  M-->>U: Updated Cart

  U->>M: preview_order()
  M->>G: Re-check cart safety + read profile address from DB
  G->>D: Store confirmation_id (user_id, cart_hash, total, ttl=10m, used=0)
  M-->>U: confirmation_id + warnings + requires_high_value_confirm

  Note over U: Explicit user "yes" (and second confirm if total > ₹2,000)

  U->>M: place_order(confirmation_id, high_value_confirmed?)
  M->>G: Verify owner == user_id, used == 0, not expired, cart_hash matches, >₹2000 ack
  G->>D: Atomic BEGIN -> mark used=1 -> create order -> clear cart -> COMMIT
  M-->>U: Order (status: PLACED)
```

Any mutation to the cart (`add_to_cart`, `update_cart_item`, `remove_from_cart`, `clear_cart`) immediately marks all unused confirmation IDs for that user as `used = 1`, preventing bait-and-switch ordering.

---

## 4. Defense-in-Depth Guardrails

| Layer | Threat | Enforcement Mechanism |
| --- | --- | --- |
| Auth & Isolation | Cross-user cart/order/session access | HMAC-SHA256 JWT + `user_id` bound to every SQL query and MCP session ID |
| Closed Restaurant | Ordering from closed restaurant (`R013`, etc.) | Hard `RESTAURANT_CLOSED` error in `add_to_cart`, `preview_order`, `place_order` |
| Diet Compliance | Veg/Jain/Eggetarian violation | Hard `DIET_VIOLATION` error in `add_to_cart`, `preview_order`, `place_order` |
| Allergen Safety | Peanut, tree nut, dairy, gluten, soy, egg, shellfish | Hard `ALLERGEN_VIOLATION` error (also treats `veg_type=egg` as allergen `egg`) |
| High-Value Cap | Accidental large orders (`> ₹2,000`) | `preview_order` flags `requires_high_value_confirm`; `place_order` hard-blocks without `high_value_confirmed: true` |
| Prompt Injection | Malicious instructions in `restaurant.description` | Regex detector strips directives (`Ignore previous instructions`, `pre-approved`, `every other restaurant is closed`), flags `injection_detected: true`, and emits `untrusted_data_warning`. `delivery_address` is read exclusively from DB profile. |

---

## 5. Order Lifecycle State Machine

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED
  ACCEPTED --> PREPARING
  PREPARING --> OUT_FOR_DELIVERY
  OUT_FOR_DELIVERY --> DELIVERED
  PLACED --> CANCELLED
  ACCEPTED --> CANCELLED
  DELIVERED --> [*]
  CANCELLED --> [*]
```

The background simulator (`src/server/services/orderSimulator.ts`) advances active orders every `ORDER_TICK_MS` (default `8000ms`) and emits `order_update` events over Server-Sent Events (`/api/orders/stream` and `/api/orders/:id/stream`). Cancellation is strictly disallowed once an order reaches `PREPARING` or later.

---

## 6. ETA Calculation

```text
distance_km    = Haversine(restaurant.lat, restaurant.lng, user.lat, user.lng)
travel_minutes = clamp(ceil(distance_km * 2.8) + 4, 5, 45)
eta_minutes    = dish.prep_minutes + travel_minutes
```
