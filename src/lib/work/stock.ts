import "server-only";
import { getDb } from "@/lib/db";
import { BridgeError, setProductQuantity } from "@/lib/opencart/client";

/**
 * Quantity of products that CartFlow itself created (approved exception): only items in CartFlow's
 * own sent log, only the `quantity` column, only if the shop still has the quantity CartFlow knows
 * (so a sale in the meantime is never overwritten), with undo.
 */

export type QuantityState = { quantity: number; undoId: number | null };
export type QuantityOutcome = { itemId: number; ok: boolean; message?: string; fatal?: boolean };

type Target = { itemId: number; productId: number; model: string };

function target(itemId: number): Target | null {
  const r = getDb()
    .prepare(
      `SELECT w.item_id, w.oc_product_id, COALESCE(sc.model, i.oc_code, i.code) AS model
       FROM item_work w
       JOIN scan_items i ON i.id = w.item_id
       LEFT JOIN shop_codes sc ON sc.product_id = w.oc_product_id
       WHERE w.item_id = ? AND w.send_status = 'sent' AND w.oc_product_id IS NOT NULL`,
    )
    .get(itemId) as { item_id: number; oc_product_id: number; model: string } | undefined;
  return r ? { itemId: r.item_id, productId: r.oc_product_id, model: r.model } : null;
}

/** Known quantity per sent item: last applied/undone change, else the quantity it was created with. */
export function quantityStates(): Map<number, QuantityState> {
  const out = new Map<number, QuantityState>();
  const rows = getDb()
    .prepare(
      `SELECT w.item_id, COALESCE(json_extract(w.fields_json, '$.quantity'), 0) AS sent_qty,
              c.id AS cid, c.status AS cstatus, c.from_qty, c.to_qty
       FROM item_work w
       LEFT JOIN quantity_changes c ON c.id = (
         SELECT id FROM quantity_changes x WHERE x.item_id = w.item_id AND x.status IN ('applied','undone') ORDER BY x.id DESC LIMIT 1)
       WHERE w.send_status = 'sent' AND w.oc_product_id IS NOT NULL`,
    )
    .all() as { item_id: number; sent_qty: number; cid: number | null; cstatus: string | null; from_qty: number; to_qty: number }[];
  for (const r of rows) {
    if (r.cid == null) out.set(r.item_id, { quantity: Number(r.sent_qty) || 0, undoId: null });
    else if (r.cstatus === "undone") out.set(r.item_id, { quantity: r.from_qty, undoId: null });
    else out.set(r.item_id, { quantity: r.to_qty, undoId: r.cid });
  }
  return out;
}

function log(t: Target, from: number, to: number, status: string, error: string | null): number {
  const res = getDb()
    .prepare(
      `INSERT INTO quantity_changes (item_id, product_id, model, from_qty, to_qty, status, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(t.itemId, t.productId, t.model, from, to, status, error, new Date().toISOString());
  return Number(res.lastInsertRowid);
}

const FATAL = ["stock_disabled", "unknown_action", "unauthorized", "forbidden", "network", "timeout", "bad_response", "not_configured"];

function explain(e: unknown): { code: string; text: string } {
  if (e instanceof BridgeError) {
    if (e.code === "stock_disabled")
      return { code: e.code, text: "Η γέφυρα δεν επιτρέπει αλλαγή ποσότητας. Χρειάζεται νέο zip με --allow-stock (γέφυρα 2.7)." };
    if (e.code === "unknown_action")
      return { code: e.code, text: "Η γέφυρα στο e-shop είναι παλιά έκδοση. Ανέβασε τη γέφυρα 2.7 (zip με --allow-stock)." };
    if (e.code === "not_found") return { code: e.code, text: "Το προϊόν δεν βρέθηκε στο e-shop (ίσως διαγράφηκε)." };
    if (e.code === "model_mismatch") return { code: e.code, text: "Ο κωδικός του προϊόντος στο e-shop έχει αλλάξει — δεν έγινε τίποτα." };
    if (e.code === "quantity_changed")
      return { code: e.code, text: `Η ποσότητα στο e-shop άλλαξε στο μεταξύ (τώρα ${e.message.match(/-?\d+/)?.[0] ?? "?"}) — π.χ. από πώληση ή από το admin. Δεν άλλαξε τίποτα· δες το στο admin.` };
    return { code: e.code, text: e.message };
  }
  return { code: "error", text: e instanceof Error ? e.message : String(e) };
}

/** Sets the quantity of the given items one by one; stops when the bridge refuses the action altogether. */
export async function setQuantities(itemIds: number[], to: number): Promise<QuantityOutcome[]> {
  const states = quantityStates();
  const out: QuantityOutcome[] = [];
  for (const id of itemIds) {
    const t = target(id);
    if (!t) {
      out.push({ itemId: id, ok: false, message: "Δεν είναι προϊόν που δημιούργησε το CartFlow." });
      continue;
    }
    const from = states.get(id)?.quantity ?? 0;
    if (from === to) {
      out.push({ itemId: id, ok: true, message: `Είχε ήδη ποσότητα ${to}.` });
      continue;
    }
    try {
      await setProductQuantity({ productId: t.productId, model: t.model, from, to });
      log(t, from, to, "applied", null);
      out.push({ itemId: id, ok: true, message: `Ποσότητα ${from} → ${to}` });
    } catch (e) {
      const m = explain(e);
      log(t, from, to, "failed", m.text);
      const fatal = !(e instanceof BridgeError) || FATAL.includes(m.code);
      out.push({ itemId: id, ok: false, message: m.text, fatal });
      if (fatal) break;
    }
  }
  return out;
}

/** Reverts one applied quantity change, only if the shop still has the quantity CartFlow set. */
export async function undoQuantity(changeId: number): Promise<QuantityOutcome> {
  const c = getDb()
    .prepare("SELECT id, item_id, product_id, model, from_qty, to_qty, status FROM quantity_changes WHERE id = ?")
    .get(changeId) as
    | { id: number; item_id: number; product_id: number; model: string; from_qty: number; to_qty: number; status: string }
    | undefined;
  if (!c || c.status !== "applied") return { itemId: c?.item_id ?? 0, ok: false, message: "Δεν υπάρχει αλλαγή για αναίρεση." };
  const t = target(c.item_id);
  if (!t || t.productId !== c.product_id) return { itemId: c.item_id, ok: false, message: "Δεν είναι προϊόν του CartFlow." };
  try {
    await setProductQuantity({ productId: c.product_id, model: c.model, from: c.to_qty, to: c.from_qty });
  } catch (e) {
    return { itemId: c.item_id, ok: false, message: explain(e).text };
  }
  getDb().prepare("UPDATE quantity_changes SET status = 'undone', undone_at = ? WHERE id = ?").run(new Date().toISOString(), c.id);
  return { itemId: c.item_id, ok: true, message: `Ποσότητα ξανά ${c.from_qty}` };
}
