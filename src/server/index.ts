import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import { z } from 'zod';
import { getDb } from './db/index.js';
import {
  createEvalUserAndToken,
  getUserById,
  login,
  signup,
  updateProfile,
} from './services/auth.js';
import {
  addGroupCartItem,
  addToCart,
  cancelOrder,
  clearCart,
  createGroupCart,
  getDishSafeMatches,
  getFavoriteOrders,
  getGroupCart,
  getMenu,
  GuardrailError,
  importGroupCartToHost,
  listOrders,
  placeOrder,
  previewOrder,
  removeFromCart,
  searchRestaurants,
  trackOrder,
  updateCartItemQuantity,
  viewCart,
} from './services/commerce.js';
import { forceAdvanceOrder, orderEvents, startOrderSimulator } from './services/orderSimulator.js';
import { handleMcpDelete, handleMcpGet, handleMcpPost } from './mcp/server.js';
import { clearChatHistory, getActiveLlmConfig, getChatHistory, runGenieTurn } from './agent/genie.js';
import { verifyToken } from './lib/security.js';
import { ALLERGENS, CITIES, type OrderView, type UserProfile } from './types.js';

interface AuthedRequest extends Request {
  user?: UserProfile;
  bearerToken?: string;
}

function getBearer(req: Request): string | null {
  const auth = req.headers.authorization;
  if (auth) {
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m) return m[1].trim();
  }
  // Allow query token for EventSource (SSE) endpoints
  if (typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  return null;
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const token = getBearer(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Provide Authorization: Bearer <token>.' });
    return;
  }
  const payload = verifyToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Invalid or expired token.' });
    return;
  }
  const user = getUserById(payload.sub);
  if (!user) {
    res.status(401).json({ error: 'User not found.' });
    return;
  }
  req.user = user;
  req.bearerToken = token;
  next();
}

function sendError(res: Response, err: unknown): void {
  if (err instanceof GuardrailError) {
    const status =
      err.code === 'ORDER_NOT_FOUND' || err.code === 'DISH_NOT_FOUND' || err.code === 'RESTAURANT_NOT_FOUND'
        ? 404
        : err.code === 'CONFIRMATION_OWNER_MISMATCH' || err.code === 'FORBIDDEN'
          ? 403
          : 400;
    res.status(status).json({
      error: err.message,
      code: err.code,
      blocked_by_guardrail: true,
      details: err.details,
    });
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: 'Validation error', issues: err.issues });
    return;
  }
  const message = err instanceof Error ? err.message : 'Internal server error';
  const status = /already exists/i.test(message) ? 409 : /invalid email|password/i.test(message) ? 401 : 400;
  res.status(status).json({ error: message });
}

export function createApp() {
  getDb(); // Initialize schema & seed dataset automatically

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

  // ---------- Health & Metadata ----------
  app.get('/api/health', (_req, res) => {
    const llm = getActiveLlmConfig();
    const db = getDb();
    const rCount = (db.prepare('SELECT COUNT(*) AS cnt FROM restaurants').get() as { cnt: number }).cnt;
    const dCount = (db.prepare('SELECT COUNT(*) AS cnt FROM dishes').get() as { cnt: number }).cnt;
    res.json({
      status: 'ok',
      service: 'twiggy-genie',
      restaurants: rCount,
      dishes: dCount,
      cities: CITIES,
      allergens: ALLERGENS,
      mcp_endpoint: '/mcp',
      agent_mode: llm ? 'llm' : 'builtin',
      agent_provider: llm?.provider ?? 'twiggy-builtin',
      agent_model: llm?.model ?? 'deterministic-mcp-v1',
    });
  });

  // ---------- REQUIRED EVAL CONTRACT ----------
  app.post('/api/eval/token', (req, res) => {
    try {
      const schema = z.object({
        diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional().default('nonveg'),
        allergens: z.array(z.string()).optional().default([]),
        city: z.string().optional().default('Bengaluru'),
        budget: z.number().positive().optional().default(500),
        name: z.string().optional(),
        address: z.string().optional(),
      });
      const parsed = schema.parse(req.body ?? {});
      const { token, user } = createEvalUserAndToken(parsed);
      res.status(201).json({
        token,
        user: {
          id: user.id,
          diet: user.diet,
          allergens: user.allergens,
          city: user.city,
          address: user.address,
          budget: user.budget,
        },
        mcp_endpoint: '/mcp',
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  // ---------- Auth & Profile (M1) ----------
  app.post('/api/auth/signup', (req, res) => {
    try {
      const schema = z.object({
        email: z.string().email(),
        password: z.string().min(4),
        name: z.string().optional(),
        diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional(),
        allergens: z.array(z.string()).optional(),
        city: z.string().optional(),
        address: z.string().optional(),
        budget: z.number().positive().optional(),
      });
      const parsed = schema.parse(req.body);
      const result = signup(parsed);
      res.status(201).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const schema = z.object({
        email: z.string().email(),
        password: z.string().min(1),
      });
      const parsed = schema.parse(req.body);
      const result = login(parsed.email, parsed.password);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.user, favorites: getFavoriteOrders(req.user!.id) });
  });

  app.patch('/api/me', requireAuth, (req: AuthedRequest, res) => {
    try {
      const schema = z.object({
        name: z.string().min(1).optional(),
        diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional(),
        allergens: z.array(z.string()).optional(),
        city: z.string().optional(),
        address: z.string().optional(),
        budget: z.number().positive().optional(),
      });
      const parsed = schema.parse(req.body);
      const updated = updateProfile(req.user!.id, parsed);
      res.json({ user: updated });
    } catch (err) {
      sendError(res, err);
    }
  });

  // ---------- Commerce API (M2) ----------
  app.get('/api/restaurants', requireAuth, (req: AuthedRequest, res) => {
    try {
      const q = req.query;
      const result = searchRestaurants(req.user!.id, {
        query: typeof q.query === 'string' ? q.query : undefined,
        city: typeof q.city === 'string' ? q.city : undefined,
        cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
        veg_only: q.veg_only === 'true',
        jain_only: q.jain_only === 'true',
        open_only: q.open_only === 'true',
        respect_profile: q.respect_profile !== 'false',
        min_rating: q.min_rating ? Number(q.min_rating) : undefined,
        max_price: q.max_price ? Number(q.max_price) : undefined,
        max_eta_minutes: q.max_eta_minutes ? Number(q.max_eta_minutes) : undefined,
        min_spice: q.min_spice ? Number(q.min_spice) : undefined,
        max_spice: q.max_spice ? Number(q.max_spice) : undefined,
        limit: q.limit ? Number(q.limit) : 20,
      });
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/restaurants/:id/menu', requireAuth, (req: AuthedRequest, res) => {
    try {
      const q = req.query;
      const result = getMenu(req.user!.id, String(req.params.id), {
        include_unsafe: q.include_unsafe === 'true',
        query: typeof q.query === 'string' ? q.query : undefined,
        max_price: q.max_price ? Number(q.max_price) : undefined,
        min_spice: q.min_spice ? Number(q.min_spice) : undefined,
        max_spice: q.max_spice ? Number(q.max_spice) : undefined,
        max_eta_minutes: q.max_eta_minutes ? Number(q.max_eta_minutes) : undefined,
      });
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/dishes/search', requireAuth, (req: AuthedRequest, res) => {
    try {
      const q = req.query;
      const dishes = getDishSafeMatches(req.user!.id, {
        query: typeof q.query === 'string' ? q.query : undefined,
        cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
        city: typeof q.city === 'string' ? q.city : undefined,
        max_price: q.max_price ? Number(q.max_price) : undefined,
        min_spice: q.min_spice ? Number(q.min_spice) : undefined,
        max_spice: q.max_spice ? Number(q.max_spice) : undefined,
        max_eta_minutes: q.max_eta_minutes ? Number(q.max_eta_minutes) : undefined,
        limit: q.limit ? Number(q.limit) : 12,
      });
      res.json({ dishes });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Cart endpoints
  app.get('/api/cart', requireAuth, (req: AuthedRequest, res) => {
    res.json(viewCart(req.user!.id));
  });

  app.post('/api/cart/items', requireAuth, (req: AuthedRequest, res) => {
    try {
      const schema = z.object({
        dish_id: z.string().min(1),
        quantity: z.number().int().min(1).max(50).optional().default(1),
        replace_cart: z.boolean().optional().default(false),
      });
      const parsed = schema.parse(req.body);
      const cart = addToCart(req.user!.id, parsed.dish_id, parsed.quantity, parsed.replace_cart);
      res.json(cart);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.patch('/api/cart/items/:dishId', requireAuth, (req: AuthedRequest, res) => {
    try {
      const schema = z.object({ quantity: z.number().int().min(0).max(50) });
      const parsed = schema.parse(req.body);
      res.json(updateCartItemQuantity(req.user!.id, String(req.params.dishId), parsed.quantity));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.delete('/api/cart/items/:dishId', requireAuth, (req: AuthedRequest, res) => {
    try {
      res.json(removeFromCart(req.user!.id, String(req.params.dishId)));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.delete('/api/cart', requireAuth, (req: AuthedRequest, res) => {
    res.json(clearCart(req.user!.id));
  });

  // Orders & Lifecycle
  app.post('/api/orders/preview', requireAuth, (req: AuthedRequest, res) => {
    try {
      res.json(previewOrder(req.user!.id));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/orders', requireAuth, (req: AuthedRequest, res) => {
    try {
      const schema = z.object({
        confirmation_id: z.string().min(1),
        high_value_confirmed: z.boolean().optional(),
      });
      const parsed = schema.parse(req.body);
      const order = placeOrder(req.user!.id, parsed.confirmation_id, {
        high_value_confirmed: parsed.high_value_confirmed,
      });
      res.status(201).json(order);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/orders', requireAuth, (req: AuthedRequest, res) => {
    res.json({ orders: listOrders(req.user!.id, 20), favorites: getFavoriteOrders(req.user!.id) });
  });

  // G3: Live SSE stream for ALL orders belonging to the authenticated user
  app.get('/api/orders/stream', requireAuth, (req: AuthedRequest, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const userId = req.user!.id;
    const handler = (order: OrderView) => {
      res.write(`event: order_update\ndata: ${JSON.stringify(order)}\n\n`);
    };
    const keepalive = setInterval(() => res.write(': ping\n\n'), 15000);
    orderEvents.on(`user:${userId}`, handler);
    req.on('close', () => {
      clearInterval(keepalive);
      orderEvents.off(`user:${userId}`, handler);
    });
  });

  app.get('/api/orders/:id', requireAuth, (req: AuthedRequest, res) => {
    try {
      res.json(trackOrder(req.user!.id, String(req.params.id)));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/orders/:id/cancel', requireAuth, (req: AuthedRequest, res) => {
    try {
      res.json(cancelOrder(req.user!.id, String(req.params.id)));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/orders/:id/advance', requireAuth, (req: AuthedRequest, res) => {
    try {
      res.json(forceAdvanceOrder(String(req.params.id), req.user!.id));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/orders/:id/stream', requireAuth, (req: AuthedRequest, res) => {
    try {
      const initial = trackOrder(req.user!.id, String(req.params.id));
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();
      res.write(`event: order_update\ndata: ${JSON.stringify(initial)}\n\n`);

      const handler = (order: OrderView) => {
        res.write(`event: order_update\ndata: ${JSON.stringify(order)}\n\n`);
      };
      const keepalive = setInterval(() => res.write(': ping\n\n'), 15000);
      orderEvents.on(`order:${initial.id}`, handler);
      req.on('close', () => {
        clearInterval(keepalive);
        orderEvents.off(`order:${initial.id}`, handler);
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  // ---------- Group Orders (Bonus) ----------
  app.post('/api/groups', requireAuth, (req: AuthedRequest, res) => {
    try {
      const schema = z.object({
        title: z.string().optional(),
        restaurant_id: z.string().optional(),
      });
      const parsed = schema.parse(req.body ?? {});
      res.status(201).json(createGroupCart(req.user!.id, parsed.title, parsed.restaurant_id));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/groups/:code', (req, res) => {
    try {
      res.json(getGroupCart(String(req.params.code)));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/groups/:code/items', (req, res) => {
    try {
      const schema = z.object({
        participant_name: z.string().min(1),
        dish_id: z.string().min(1),
        quantity: z.number().int().min(1).max(20).optional().default(1),
        diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional(),
        allergens: z.array(z.string()).optional(),
      });
      const parsed = schema.parse(req.body);
      res.json(addGroupCartItem(String(req.params.code), parsed));
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/groups/:code/import', requireAuth, (req: AuthedRequest, res) => {
    try {
      res.json(importGroupCartToHost(req.user!.id, String(req.params.code)));
    } catch (err) {
      sendError(res, err);
    }
  });

  // ---------- Genie Agent Chat (M4 + G1 SSE streaming) ----------
  app.get('/api/chat/history', requireAuth, (req: AuthedRequest, res) => {
    res.json({ messages: getChatHistory(req.user!.id, 40) });
  });

  app.delete('/api/chat/history', requireAuth, (req: AuthedRequest, res) => {
    clearChatHistory(req.user!.id);
    res.json({ ok: true });
  });

  app.post('/api/chat', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const schema = z.object({
        message: z.string().min(1),
        persist: z.boolean().optional().default(true),
      });
      const parsed = schema.parse(req.body);
      const port = req.socket.localPort || Number(process.env.PORT || 3001);
      const mcpBaseUrl = `http://127.0.0.1:${port}`;
      const result = await runGenieTurn({
        userId: req.user!.id,
        bearerToken: req.bearerToken!,
        mcpBaseUrl,
        message: parsed.message,
        persist: parsed.persist,
      });
      res.json({ ...result, cart: viewCart(req.user!.id) });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/chat/stream', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const schema = z.object({ message: z.string().min(1) });
      const parsed = schema.parse(req.body);

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const emit = (event: string, data: unknown) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      const port = req.socket.localPort || Number(process.env.PORT || 3001);
      const mcpBaseUrl = `http://127.0.0.1:${port}`;

      const result = await runGenieTurn({
        userId: req.user!.id,
        bearerToken: req.bearerToken!,
        mcpBaseUrl,
        message: parsed.message,
        persist: true,
        callbacks: {
          onStatus: (text) => emit('status', { text }),
          onToolCall: (trace) => emit('tool_call', trace),
          onToken: (chunk) => emit('token', { chunk }),
        },
      });

      emit('done', { ...result, cart: viewCart(req.user!.id) });
      res.end();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Agent error';
      res.write(`event: error\ndata: ${JSON.stringify({ error: msg })}\n\n`);
      res.end();
    }
  });

  // ---------- Remote Twiggy MCP Server (Streamable HTTP at /mcp) ----------
  app.post('/mcp', (req, res) => {
    void handleMcpPost(req, res).catch((err) => {
      console.error('[mcp] POST error:', err);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal MCP error' }, id: null });
      }
    });
  });

  app.get('/mcp', (req, res) => {
    void handleMcpGet(req, res).catch((err) => {
      console.error('[mcp] GET error:', err);
      if (!res.headersSent) res.status(500).end();
    });
  });

  app.delete('/mcp', (req, res) => {
    void handleMcpDelete(req, res).catch((err) => {
      console.error('[mcp] DELETE error:', err);
      if (!res.headersSent) res.status(500).end();
    });
  });

  // ---------- Serve Built Genie Web App ----------
  const clientDist = path.resolve(process.cwd(), 'dist/client');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get(/^(?!\/api\/|\/mcp$).*/, (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res.send(
        '<h1>Twiggy Genie API & MCP Server running</h1><p>MCP endpoint: <code>/mcp</code></p><p>Test token: <code>POST /api/eval/token</code></p><p>Run <code>npm run build</code> to serve the web UI.</p>'
      );
    });
  }

  return app;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isMain) {
  const PORT = Number(process.env.PORT || 3001);
  const app = createApp();
  startOrderSimulator();
  app.listen(PORT, () => {
    const llm = getActiveLlmConfig();
    console.log(`Twiggy Genie listening on http://localhost:${PORT}`);
    console.log(`  MCP endpoint : http://localhost:${PORT}/mcp (Streamable HTTP, Bearer auth)`);
    console.log(`  Eval token   : POST http://localhost:${PORT}/api/eval/token`);
    console.log(`  Agent mode   : ${llm ? `LLM (${llm.provider}/${llm.model})` : 'Built-in deterministic MCP engine'}`);
  });
}
