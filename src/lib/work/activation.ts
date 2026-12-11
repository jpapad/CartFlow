import "server-only";
import { getDb } from "@/lib/db";
import { BridgeError, setProductStatus } from "@/lib/opencart/client";

/**
 * Enabling / disabling products that CartFlow itself created (approved exception to the
 * "never modify existing products" rule): only items in CartFlow's own sent log,
 * only the `status` column, conditional on the current value, with undo.
 */

export type ActivationState = {
  /** 1 = enabled, 0 = disabled (as far as CartFlow knows) */
  active: boolean;
  /** latest applied change that can be undone */
  undoId: number | null;
};

/** fatal = the bridge refuses the action altogether (old bridge, no permission, bad token, no connection) → stop the run */
export type ActivationOutcome = { itemId: number; ok: boolean; message?: string; fatal?: boolean };

type Target = { itemId: number; productId: number; model: string };

/** Only items CartFlow sent successfully and that have a product id. */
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

/** Known status per sent item: last applied/undone change wins, otherwise new products are disabled (status 0). */
export function activationStates(): Map<number, ActivationState> {
  const out = new Map<number, ActivationState>();
  const rows = getDb()
    .prepare(
      `SELECT w.item_id, sc.status AS shop_status,
              (SELECT c.id FROM status_changes c WHERE c.item_id = w.item_id AND c.status IN ('applied','undone','already') ORDER BY c.id DESC LIMIT 1) AS last_id
       FROM item_work w
       LEFT JOIN shop_codes sc ON sc.product_id = w.oc_product_id
       WHERE w.send_status = 'sent' AND w.oc_product_id IS NOT NULL`,
    )
    .all() as { item_id: number; shop_status: number | null; last_id: number | null }[];
  const getChange = getDb().prepare("SELECT status, to_status, from_status FROM status_changes WHERE id = ?");
  for (const r of rows) {
    let active = r.shop_status === 1;
    let undoId: number | null = null;
    if (r.last_id != null) {
      const c = getChange.get(r.last_id) as { status: string; to_status: number; from_status: number };
      if (c.status === "undone") active = c.from_status === 1;
      else {
        active = c.to_status === 1;
        if (c.status === "applied") undoId = r.last_id;
      }
    }
    out.set(r.item_id, { active, undoId });
  }
  return out;
}

function log(t: Target, from: number, to: number, status: string, error: string | null): number {
  const res = getDb()
    .prepare(
      `INSERT INTO status_changes (item_id, product_id, model, from_status, to_status, status, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(t.itemId, t.productId, t.model, from, to, status, error, new Date().toISOString());
  return Number(res.lastInsertRowid);
}

function setLocalStatus(productId: number, status: number) {
  getDb().prepare("UPDATE shop_codes SET status = ? WHERE product_id = ?").run(status, productId);
}

function message(e: unknown): { code: string; text: string } {
  if (e instanceof BridgeError) {
    if (e.code === "activate_disabled")
      return { code: e.code, text: "Η γέφυρα δεν επιτρέπει ενεργοποίηση. Χρειάζεται νέο zip με --allow-activate (γέφυρα 2.6)." };
    if (e.code === "unknown_action")
      return { code: e.code, text: "Η γέφυρα στο e-shop είναι παλιά έκδοση. Ανέβασε τη γέφυρα 2.6 (zip με --allow-activate)." };
    if (e.code === "not_found") return { code: e.code, text: "Το προϊόν δεν βρέθηκε στο e-shop (ίσως διαγράφηκε)." };
    if (e.code === "model_mismatch") return { code: e.code, text: "Ο κωδικός του προϊόντος στο e-shop έχει αλλάξει — δεν έγινε τίποτα." };
    return { code: e.code, text: e.message };
  }
  return { code: "error", text: e instanceof Error ? e.message : String(e) };
}

/** Enables the given items one by one. Stops early if the bridge refuses the action altogether. */
export function activateItems(itemIds: number[]): Promise<ActivationOutcome[]> {
  return setStatusItems(itemIds, 1);
}

/** Disables (1 → 0) CartFlow's own products, e.g. to fix mistakes before showing them again. */
export function deactivateItems(itemIds: number[]): Promise<ActivationOutcome[]> {
  return setStatusItems(itemIds, 0);
}

async function setStatusItems(itemIds: number[], to: 0 | 1): Promise<ActivationOutcome[]> {
  const from: 0 | 1 = to === 1 ? 0 : 1;
  const same = to === 1 ? "Ήταν ήδη ενεργό." : "Ήταν ήδη ανενεργό.";
  // No skipping on CartFlow's own idea of the status: it may have been changed in the admin.
  // The bridge's conditional update decides (409 status_changed → already in the wanted state).
  const out: ActivationOutcome[] = [];
  for (const id of itemIds) {
    const t = target(id);
    if (!t) {
      out.push({ itemId: id, ok: false, message: "Δεν είναι προϊόν που δημιούργησε το CartFlow." });
      continue;
    }
    try {
      await setProductStatus({ productId: t.productId, model: t.model, from, to });
      log(t, from, to, "applied", null);
      setLocalStatus(t.productId, to);
      out.push({ itemId: id, ok: true });
    } catch (e) {
      const m = message(e);
      if (m.code === "status_changed") {
        // Already in the wanted state (e.g. changed from the admin) — record it, nothing to undo.
        log(t, to, to, "already", m.text);
        setLocalStatus(t.productId, to);
        out.push({ itemId: id, ok: true, message: `${same.slice(0, -1)} στο e-shop.` });
        continue;
      }
      log(t, from, to, "failed", m.text);
      const fatal =
        !(e instanceof BridgeError) ||
        ["activate_disabled", "unknown_action", "unauthorized", "forbidden", "network", "timeout", "bad_response", "not_configured"].includes(m.code);
      out.push({ itemId: id, ok: false, message: m.text, fatal });
      if (fatal) break;
    }
  }
  return out;
}

/** Reverts one applied status change (activation or deactivation), only if the product still has the new status. */
export async function undoActivation(changeId: number): Promise<ActivationOutcome> {
  const c = getDb()
    .prepare("SELECT id, item_id, product_id, model, from_status, to_status, status FROM status_changes WHERE id = ?")
    .get(changeId) as
    | { id: number; item_id: number; product_id: number; model: string; from_status: number; to_status: number; status: string }
    | undefined;
  if (!c || c.status !== "applied") return { itemId: c?.item_id ?? 0, ok: false, message: "Δεν υπάρχει αλλαγή για αναίρεση." };
  const t = target(c.item_id);
  if (!t || t.productId !== c.product_id) return { itemId: c.item_id, ok: false, message: "Δεν είναι προϊόν του CartFlow." };
  try {
    await setProductStatus({ productId: c.product_id, model: c.model, from: c.to_status as 0 | 1, to: c.from_status as 0 | 1 });
  } catch (e) {
    const m = message(e);
    if (m.code !== "status_changed") return { itemId: c.item_id, ok: false, message: m.text };
    // Someone already changed it back in the admin — just mark the record.
  }
  getDb().prepare("UPDATE status_changes SET status = 'undone', undone_at = ? WHERE id = ?").run(new Date().toISOString(), c.id);
  setLocalStatus(c.product_id, c.from_status);
  return { itemId: c.item_id, ok: true };
}
