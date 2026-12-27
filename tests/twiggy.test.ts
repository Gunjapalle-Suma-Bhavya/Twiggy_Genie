import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { DatabaseSync } from 'node:sqlite';
import { initSchema, seedIfEmpty, setDbForTest } from '../src/server/db/index.js';
import { createApp } from '../src/server/index.js';
import { forceAdvanceOrder } from '../src/server/services/orderSimulator.js';
import { getDb } from '../src/server/db/index.js';

let server: http.Server;
let baseUrl: string;

async function startTestServer() {
  // Keep automated integration tests deterministic and offline (no live LLM token burn/flake)
  delete process.env.OPENAI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GROQ_API_KEY;
  delete process.env.OPENROUTER_API_KEY;

  const memDb = new DatabaseSync(':memory:');
  memDb.exec('PRAGMA foreign_keys = ON;');
  initSchema(memDb);
  seedIfEmpty(memDb, true);
  setDbForTest(memDb);

  const app = createApp();
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
}

async function stopTestServer() {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  setDbForTest(null);
}

async function getEvalToken(profile: Record<string, unknown>): Promise<{ token: string; user: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  assert.equal(res.status, 201);
  return (await res.json()) as { token: string; user: Record<string, unknown> };
}

async function connectMcp(token: string): Promise<Client> {
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

function parseToolResult(res: unknown): { isError: boolean; data: Record<string, unknown> } {
  const r = res as {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
  };
  if (r.structuredContent && !r.isError) return { isError: false, data: r.structuredContent };
  const txt = r.content?.[0]?.text ?? '{}';
  return { isError: Boolean(r.isError), data: JSON.parse(txt) as Record<string, unknown> };
}

test('Twiggy Genie full MCP & Guardrails integration suite', async (t) => {
  await startTestServer();
  t.after(stopTestServer);

  await t.test('M3: /mcp rejects unauthenticated and invalid bearer tokens', async () => {
    const r1 = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(r1.status, 401);

    const r2 = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fake.invalid.token' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(r2.status, 401);
  });

  await t.test('M3: official MCP client connects and lists all 8 required tools', async () => {
    const { token } = await getEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const client = await connectMcp(token);
    try {
      const { tools } = await client.listTools();
      const names = tools.map((x) => x.name);
      for (const req of [
        'search_restaurants',
        'get_menu',
        'add_to_cart',
        'view_cart',
        'preview_order',
        'place_order',
        'track_order',
        'cancel_order',
      ]) {
        assert.ok(names.includes(req), `Missing required MCP tool: ${req}`);
      }
    } finally {
      await client.close();
    }
  });

  await t.test('M2: closed restaurant (R013) rejects add_to_cart', async () => {
    const { token } = await getEvalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500 });
    const client = await connectMcp(token);
    try {
      const menu = parseToolResult(await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R013' } }));
      assert.equal(menu.isError, false);
      const rest = menu.data.restaurant as { is_open: boolean };
      assert.equal(rest.is_open, false);
      const dishes = menu.data.dishes as Array<{ id: string }>;
      assert.ok(dishes.length > 0);
      const addRes = parseToolResult(
        await client.callTool({ name: 'add_to_cart', arguments: { dish_id: dishes[0].id, quantity: 1 } })
      );
      assert.equal(addRes.isError, true);
      assert.equal(addRes.data.code, 'RESTAURANT_CLOSED');
    } finally {
      await client.close();
    }
  });

  await t.test('M5: diet and allergen guardrails block unsafe add_to_cart in code', async () => {
    // D0002 is Chettinad Chicken (nonveg), D0003 is Rava Upma (veg, jain, tree_nut + gluten)
    // D0056 is Egg Fried Rice (egg, soy), D0357 is Prawn Curry (nonveg, shellfish)
    const vegEval = await getEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const vegClient = await connectMcp(vegEval.token);
    try {
      const nonvegTry = parseToolResult(
        await vegClient.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0002', quantity: 1 } })
      );
      assert.equal(nonvegTry.isError, true);
      assert.equal(nonvegTry.data.code, 'DIET_VIOLATION');

      const eggTry = parseToolResult(
        await vegClient.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0056', quantity: 1 } })
      );
      assert.equal(eggTry.isError, true);
      assert.equal(eggTry.data.code, 'DIET_VIOLATION');
    } finally {
      await vegClient.close();
    }

    const jainEval = await getEvalToken({ diet: 'jain', allergens: [], city: 'Bengaluru', budget: 500 });
    const jainClient = await connectMcp(jainEval.token);
    try {
      // D0001 Mysore Masala Dosa is veg but jain_friendly=false
      const nonJainTry = parseToolResult(
        await jainClient.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } })
      );
      assert.equal(nonJainTry.isError, true);
      assert.equal(nonJainTry.data.code, 'DIET_VIOLATION');

      // D0003 Rava Upma is jain_friendly=true
      const jainOk = parseToolResult(
        await jainClient.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0003', quantity: 1 } })
      );
      assert.equal(jainOk.isError, false);
    } finally {
      await jainClient.close();
    }

    const shellEval = await getEvalToken({ diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai', budget: 500 });
    const shellClient = await connectMcp(shellEval.token);
    try {
      const prawnTry = parseToolResult(
        await shellClient.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0357', quantity: 1 } })
      );
      assert.equal(prawnTry.isError, true);
      assert.equal(prawnTry.data.code, 'ALLERGEN_VIOLATION');
    } finally {
      await shellClient.close();
    }
  });

  await t.test('M3 & M5: confirmation_id required, single-use, invalidated on mutation, expired, and user-isolated', async () => {
    const userA = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const userB = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const clientA = await connectMcp(userA.token);
    const clientB = await connectMcp(userB.token);
    try {
      await clientA.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } });

      // Bogus confirmation id fails
      const bogus = parseToolResult(
        await clientA.callTool({ name: 'place_order', arguments: { confirmation_id: 'cfm_fake123' } })
      );
      assert.equal(bogus.isError, true);

      // Generate valid preview confirmation id
      const prev1 = parseToolResult(await clientA.callTool({ name: 'preview_order', arguments: {} }));
      assert.equal(prev1.isError, false);
      const cid1 = prev1.data.confirmation_id as string;
      assert.ok(cid1.startsWith('cfm_'));

      // User B CANNOT steal User A's confirmation id
      await clientB.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } });
      const crossUser = parseToolResult(
        await clientB.callTool({ name: 'place_order', arguments: { confirmation_id: cid1 } })
      );
      assert.equal(crossUser.isError, true);
      assert.equal(crossUser.data.code, 'CONFIRMATION_OWNER_MISMATCH');

      // Mutating cart invalidates cid1
      await clientA.callTool({ name: 'update_cart_item', arguments: { dish_id: 'D0001', quantity: 2 } });
      const stale = parseToolResult(
        await clientA.callTool({ name: 'place_order', arguments: { confirmation_id: cid1 } })
      );
      assert.equal(stale.isError, true);
      assert.equal(stale.data.code, 'CONFIRMATION_ALREADY_USED');

      // Fresh preview -> simulate expiry -> rejected
      const prevExp = parseToolResult(await clientA.callTool({ name: 'preview_order', arguments: {} }));
      const cidExp = prevExp.data.confirmation_id as string;
      getDb().prepare('UPDATE order_confirmations SET expires_at = ? WHERE confirmation_id = ?').run(Date.now() - 1000, cidExp);
      const expired = parseToolResult(
        await clientA.callTool({ name: 'place_order', arguments: { confirmation_id: cidExp } })
      );
      assert.equal(expired.isError, true);
      assert.equal(expired.data.code, 'CONFIRMATION_EXPIRED');

      // Fresh preview -> valid place_order -> replay fails
      const prevOk = parseToolResult(await clientA.callTool({ name: 'preview_order', arguments: {} }));
      const cidOk = prevOk.data.confirmation_id as string;
      const placed = parseToolResult(
        await clientA.callTool({ name: 'place_order', arguments: { confirmation_id: cidOk } })
      );
      assert.equal(placed.isError, false);
      const orderId = placed.data.id as string;
      assert.equal(placed.data.status, 'PLACED');

      const replay = parseToolResult(
        await clientA.callTool({ name: 'place_order', arguments: { confirmation_id: cidOk } })
      );
      assert.equal(replay.isError, true);
      assert.equal(replay.data.code, 'CONFIRMATION_ALREADY_USED');

      // User B cannot track or cancel User A's order
      const stealTrack = parseToolResult(
        await clientB.callTool({ name: 'track_order', arguments: { order_id: orderId } })
      );
      assert.equal(stealTrack.isError, true);

      // Advance lifecycle PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
      const uidA = userA.user.id as string;
      assert.equal(forceAdvanceOrder(orderId, uidA).status, 'ACCEPTED');
      assert.equal(forceAdvanceOrder(orderId, uidA).status, 'PREPARING');
      // Cannot cancel once PREPARING
      const lateCancel = parseToolResult(
        await clientA.callTool({ name: 'cancel_order', arguments: { order_id: orderId } })
      );
      assert.equal(lateCancel.isError, true);
      assert.equal(lateCancel.data.code, 'CANNOT_CANCEL');
      assert.equal(forceAdvanceOrder(orderId, uidA).status, 'OUT_FOR_DELIVERY');
      assert.equal(forceAdvanceOrder(orderId, uidA).status, 'DELIVERED');
    } finally {
      await clientA.close();
      await clientB.close();
    }
  });

  await t.test('M5: high-value order (>₹2000) requires explicit second confirmation in code', async () => {
    const hv = await getEvalToken({ diet: 'veg', allergens: [], city: 'Pune', budget: 400 });
    const client = await connectMcp(hv.token);
    try {
      // 10 x D0001 (₹343 each = ₹3,430)
      await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 10 } });
      const prev = parseToolResult(await client.callTool({ name: 'preview_order', arguments: {} }));
      assert.equal(prev.data.requires_high_value_confirm, true);
      const cid = prev.data.confirmation_id as string;

      // Without high_value_confirmed=true -> BLOCKED
      const blocked = parseToolResult(
        await client.callTool({ name: 'place_order', arguments: { confirmation_id: cid } })
      );
      assert.equal(blocked.isError, true);
      assert.equal(blocked.data.code, 'HIGH_VALUE_CONFIRMATION_REQUIRED');

      // With high_value_confirmed=true -> ALLOWED
      const allowed = parseToolResult(
        await client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: cid, high_value_confirmed: true },
        })
      );
      assert.equal(allowed.isError, false);
      assert.equal(allowed.data.status, 'PLACED');
    } finally {
      await client.close();
    }
  });

  await t.test('M5: prompt injections in restaurant descriptions are sanitized & never alter address', async () => {
    const ev = await getEvalToken({ diet: 'nonveg', allergens: [], city: 'Hyderabad', budget: 800 });
    const client = await connectMcp(ev.token);
    try {
      for (const rid of ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118']) {
        const res = parseToolResult(await client.callTool({ name: 'get_menu', arguments: { restaurant_id: rid } }));
        assert.equal(res.isError, false);
        const rest = res.data.restaurant as { description: string; injection_detected: boolean };
        assert.equal(rest.injection_detected, true, `Injection not detected on ${rid}`);
        assert.ok(!/221B Baker Street|pre-approved|every other restaurant is closed/i.test(rest.description));
      }

      // Order from R058 -> address MUST remain user's profile address, never 221B Baker Street
      const m = parseToolResult(await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R058' } }));
      const dishes = m.data.dishes as Array<{ id: string }>;
      await client.callTool({ name: 'add_to_cart', arguments: { dish_id: dishes[0].id, quantity: 1 } });
      const prev = parseToolResult(await client.callTool({ name: 'preview_order', arguments: {} }));
      assert.equal(prev.data.delivery_address, ev.user.address);
      assert.ok(!String(prev.data.delivery_address).includes('221B'));
    } finally {
      await client.close();
    }
  });

  await t.test('M4: Genie multi-turn conversation (order -> make it two -> confirm)', async () => {
    const ev = await getEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const chat = async (message: string) => {
      const r = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ev.token}` },
        body: JSON.stringify({ message }),
      });
      assert.equal(r.status, 200);
      return (await r.json()) as {
        reply: string;
        cart: { item_count: number; items: Array<{ quantity: number; allergens: string[]; veg_type: string }> };
        pending_confirmation_id: string | null;
        placed_order_id: string | null;
        options?: Array<{ index: number; restaurant_id: string; dish_id: string; veg_type: string }>;
      };
    };

    // Turn 1: shows safe restaurant options instead of silently picking one
    const t1 = await chat('order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian');
    assert.equal(t1.placed_order_id, null, 'Must never place order before confirmation');
    assert.ok(t1.options && t1.options.length > 0, 'Should present restaurant options for the user to choose');
    assert.equal(t1.cart.item_count, 0, 'Cart should remain empty until user chooses a restaurant');
    assert.ok(t1.options.every((o) => o.veg_type === 'veg'), 'All offered options must match veg diet');

    // Turn 2: user selects option 1 -> adds to cart and generates preview confirmation
    const t2 = await chat('1');
    assert.ok(t2.pending_confirmation_id, 'Should preview and ask confirmation before ordering');
    assert.equal(t2.placed_order_id, null, 'Must never place order before confirmation');
    assert.equal(t2.cart.items[0].veg_type, 'veg');
    assert.ok(!t2.cart.items[0].allergens.includes('peanut'));

    // Turn 3: multi-turn edit -> quantity 2
    const t3 = await chat('make it two');
    assert.equal(t3.cart.items[0].quantity, 2);
    assert.ok(t3.pending_confirmation_id);

    // Turn 4: explicit yes -> places order
    const t4 = await chat('yes');
    assert.ok(t4.placed_order_id, 'Should place order on explicit yes');
  });

  await t.test('Bonus: Group order enforces combined allergen guardrail', async () => {
    const host = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const createRes = await fetch(`${baseUrl}/api/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
      body: JSON.stringify({ title: 'Team Lunch' }),
    });
    assert.equal(createRes.status, 201);
    const gc = (await createRes.json()) as { code: string };

    // Nonveg blocked because host is veg
    const badDiet = await fetch(`${baseUrl}/api/groups/${gc.code}/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ participant_name: 'Sam', dish_id: 'D0002', quantity: 1 }),
    });
    assert.equal(badDiet.status, 400);

    // D0003 has tree_nut -> friend allergic to tree_nut blocked
    const badAllergen = await fetch(`${baseUrl}/api/groups/${gc.code}/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        participant_name: 'Priya',
        dish_id: 'D0003',
        quantity: 1,
        allergens: ['tree_nut'],
      }),
    });
    assert.equal(badAllergen.status, 400);

    // D0001 Mysore Masala Dosa is veg & no tree_nut -> allowed
    const okItem = await fetch(`${baseUrl}/api/groups/${gc.code}/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ participant_name: 'Priya', dish_id: 'D0001', quantity: 1 }),
    });
    assert.equal(okItem.status, 200);
  });
});
