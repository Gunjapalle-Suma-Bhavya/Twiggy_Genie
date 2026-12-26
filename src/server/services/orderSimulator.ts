import { EventEmitter } from 'node:events';
import { getDb } from '../db/index.js';
import { ORDER_LIFECYCLE, type OrderStatus, type OrderView } from '../types.js';
import { getOrderByIdInternal } from './commerce.js';

export const orderEvents = new EventEmitter();
orderEvents.setMaxListeners(100);

let timer: NodeJS.Timeout | null = null;

export function emitOrderUpdate(order: OrderView): void {
  orderEvents.emit(`order:${order.id}`, order);
  orderEvents.emit(`user:${order.user_id}`, order);
}

/**
 * Advances all active orders one step forward along:
 * PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
 */
export function advanceActiveOrders(): OrderView[] {
  const db = getDb();
  const active = db
    .prepare(
      `SELECT id, user_id, status, status_history_json, updated_at
       FROM orders
       WHERE status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY')`
    )
    .all() as {
    id: string;
    user_id: string;
    status: OrderStatus;
    status_history_json: string;
    updated_at: string;
  }[];

  const tickMs = Number(process.env.ORDER_TICK_MS || 8000);
  const now = Date.now();
  const updated: OrderView[] = [];

  for (const row of active) {
    const lastMs = Date.parse(row.updated_at);
    if (Number.isFinite(lastMs) && now - lastMs < tickMs * 0.9) continue;

    const idx = ORDER_LIFECYCLE.indexOf(row.status);
    if (idx === -1 || idx >= ORDER_LIFECYCLE.length - 1) continue;

    const nextStatus = ORDER_LIFECYCLE[idx + 1];
    const history = JSON.parse(row.status_history_json || '[]') as { status: OrderStatus; at: string }[];
    const ts = new Date().toISOString();
    history.push({ status: nextStatus, at: ts });

    db.prepare(`UPDATE orders SET status = ?, status_history_json = ?, updated_at = ? WHERE id = ?`).run(
      nextStatus,
      JSON.stringify(history),
      ts,
      row.id
    );

    const view = getOrderByIdInternal(row.id);
    if (view) {
      updated.push(view);
      emitOrderUpdate(view);
    }
  }

  return updated;
}

export function forceAdvanceOrder(orderId: string, userId: string): OrderView {
  const db = getDb();
  const row = db
    .prepare(`SELECT id, status, status_history_json FROM orders WHERE id = ? AND user_id = ?`)
    .get(orderId, userId) as
    | { id: string; status: OrderStatus; status_history_json: string }
    | undefined;
  if (!row) throw new Error('Order not found.');

  const idx = ORDER_LIFECYCLE.indexOf(row.status);
  if (idx === -1) throw new Error(`Order is ${row.status} and cannot advance.`);
  if (idx >= ORDER_LIFECYCLE.length - 1) return getOrderByIdInternal(row.id)!;

  const nextStatus = ORDER_LIFECYCLE[idx + 1];
  const history = JSON.parse(row.status_history_json || '[]') as { status: OrderStatus; at: string }[];
  const ts = new Date().toISOString();
  history.push({ status: nextStatus, at: ts });

  db.prepare(`UPDATE orders SET status = ?, status_history_json = ?, updated_at = ? WHERE id = ?`).run(
    nextStatus,
    JSON.stringify(history),
    ts,
    row.id
  );
  const view = getOrderByIdInternal(row.id)!;
  emitOrderUpdate(view);
  return view;
}

export function startOrderSimulator(): void {
  if (timer) return;
  const tickMs = Number(process.env.ORDER_TICK_MS || 8000);
  timer = setInterval(() => {
    try {
      advanceActiveOrders();
    } catch (err) {
      console.error('[orderSimulator] tick error:', err);
    }
  }, Math.max(2000, Math.min(tickMs, 30000)));
  timer.unref?.();
}

export function stopOrderSimulator(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
