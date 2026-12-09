import "server-only";
import { getDb } from "@/lib/db";
import { BridgeError, checkSkus, updatePrice } from "@/lib/opencart/client";

/**
 * Confirmed price changes on EXISTING products — the single exception to "never modify existing
 * products". Only the `price` column, one product at a time, logged locally, undoable.
 */

export type PriceChange = {
  id: number;
  itemId: number | null;
  scanId: string | null;
  productId: number;
  model: string;
  name: string | null;
  oldPrice: number;
  newPrice: number;
  vatPct: number;
  status: "applying" | "applied" | "error" | "undoing" | "undone";
  error: string | null;
  createdAt: string;
  appliedAt: string | null;
  undoneAt: string | null;
};

type Row = {
  id: number;
  item_id: number | null;
  scan_id: string | null;
  product_id: number;
  model: string;
  name: string | null;
  old_price: number;
  new_price: number;
  vat_pct: number;
  status: PriceChange["status"];
  error: string | null;
  created_at: string;
  applied_at: string | null;
  undone_at: string | null;
};

const toChange = (r: Row): PriceChange => ({
  id: r.id,
  itemId: r.item_id,
  scanId: r.scan_id,
  productId: r.product_id,
  model: r.model,
  name: r.name,
  oldPrice: r.old_price,
  newPrice: r.new_price,
  vatPct: r.vat_pct,
  status: r.status,
  error: r.error,
  createdAt: r.created_at,
  appliedAt: r.applied_at,
  undoneAt: r.undone_at,
});

const now = () => new Date().toISOString();

export function listPriceChanges(filter: { scanId?: string; limit?: number } = {}): PriceChange[] {
  const db = getDb();
  const rows = filter.scanId
    ? db.prepare("SELECT * FROM price_changes WHERE scan_id = ? ORDER BY id DESC LIMIT ?").all(filter.scanId, filter.limit ?? 500)
    : db.prepare("SELECT * FROM price_changes ORDER BY id DESC LIMIT ?").all(filter.limit ?? 200);
  return (rows as Row[]).map(toChange);
}

function errorText(e: unknown): string {
  if (e instanceof BridgeError) {
    if (e.code === "price_changed") return "Η τιμή στο e-shop άλλαξε στο μεταξύ — κάνε νέο έλεγχο πριν την αλλάξεις.";
    if (e.code === "price_update_disabled")
      return "Η γέφυρα δεν επιτρέπει αλλαγές τιμών. Φτιάξε νέο πακέτο με --allow-price-update και ανέβασέ το.";
    if (e.code === "model_mismatch") return "Ο κωδικός (model) του προϊόντος δεν ταιριάζει πλέον.";
    return `${e.code}: ${e.message}`;
  }
  return (e as Error).message;
}

export type PriceRequest = {
  itemId: number;
  scanId: string;
  productId: number;
  model: string;
  name: string | null;
  /** net price the user saw (must still be the current one) */
  expectedPrice: number;
  /** new net price */
  newPrice: number;
  vatPct: number;
};

/** Applies one confirmed change. Never throws for bridge errors: the result is logged and returned. */
export async function applyPriceChange(req: PriceRequest): Promise<PriceChange> {
  const db = getDb();
  if (!(req.newPrice > 0) || !(req.expectedPrice >= 0)) throw new Error("Μη έγκυρη τιμή.");
  const busy = db
    .prepare("SELECT 1 FROM price_changes WHERE product_id = ? AND status IN ('applying','undoing')")
    .get(req.productId);
  if (busy) throw new Error("Υπάρχει ήδη αλλαγή σε εξέλιξη για αυτό το προϊόν.");

  const id = Number(
    db
      .prepare(
        `INSERT INTO price_changes (item_id, scan_id, product_id, model, name, old_price, new_price, vat_pct, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'applying', ?)`,
      )
      .run(req.itemId, req.scanId, req.productId, req.model, req.name, req.expectedPrice, req.newPrice, req.vatPct, now())
      .lastInsertRowid,
  );
  try {
    const r = await updatePrice({ productId: req.productId, model: req.model, expectedPrice: req.expectedPrice, newPrice: req.newPrice });
    db.prepare("UPDATE price_changes SET status = 'applied', old_price = ?, new_price = ?, applied_at = ? WHERE id = ?").run(
      r.old_price,
      r.new_price,
      now(),
      id,
    );
    patchStoredMatch(req.itemId, req.productId, r.new_price);
  } catch (e) {
    db.prepare("UPDATE price_changes SET status = 'error', error = ? WHERE id = ?").run(errorText(e), id);
  }
  return toChange(db.prepare("SELECT * FROM price_changes WHERE id = ?").get(id) as Row);
}

/** Restores the old price of an applied change (only if the shop still has the price we set). */
export async function undoPriceChange(changeId: number): Promise<PriceChange> {
  const db = getDb();
  const row = db.prepare("SELECT * FROM price_changes WHERE id = ?").get(changeId) as Row | undefined;
  if (!row) throw new Error("Δεν βρέθηκε η αλλαγή.");
  if (row.status !== "applied") throw new Error("Αναιρείται μόνο αλλαγή που έχει εφαρμοστεί.");
  const later = db
    .prepare("SELECT 1 FROM price_changes WHERE product_id = ? AND id > ? AND status IN ('applied','applying','undoing')")
    .get(row.product_id, row.id);
  if (later) throw new Error("Υπάρχει νεότερη αλλαγή τιμής για αυτό το προϊόν — αναίρεσε πρώτα εκείνη.");

  db.prepare("UPDATE price_changes SET status = 'undoing', error = NULL WHERE id = ?").run(changeId);
  try {
    await updatePrice({ productId: row.product_id, model: row.model, expectedPrice: row.new_price, newPrice: row.old_price });
    db.prepare("UPDATE price_changes SET status = 'undone', undone_at = ? WHERE id = ?").run(now(), changeId);
    if (row.item_id) patchStoredMatch(row.item_id, row.product_id, row.old_price);
  } catch (e) {
    db.prepare("UPDATE price_changes SET status = 'applied', error = ? WHERE id = ?").run(`Αναίρεση απέτυχε: ${errorText(e)}`, changeId);
  }
  return toChange(db.prepare("SELECT * FROM price_changes WHERE id = ?").get(changeId) as Row);
}

/** Keeps the cached OpenCart match of the catalogue line in sync after a change. */
function patchStoredMatch(itemId: number, productId: number, price: number) {
  const db = getDb();
  const r = db.prepare("SELECT oc_matches_json FROM scan_items WHERE id = ?").get(itemId) as { oc_matches_json: string } | undefined;
  if (!r) return;
  const matches = JSON.parse(r.oc_matches_json) as { product_id: number; price?: number }[];
  for (const m of matches) if (m.product_id === productId) m.price = price;
  db.prepare("UPDATE scan_items SET oc_matches_json = ? WHERE id = ?").run(JSON.stringify(matches), itemId);
}

/** Changes stuck in applying/undoing after a crash: verify against the shop and settle them. */
export async function settleStuckChanges(): Promise<number> {
  const db = getDb();
  const stuck = db.prepare("SELECT * FROM price_changes WHERE status IN ('applying','undoing')").all() as Row[];
  if (!stuck.length) return 0;
  const res = await checkSkus([...new Set(stuck.map((s) => s.model))]);
  const priceOf = new Map<number, number>();
  for (const r of res.results) for (const m of r.matches) if (m.price != null) priceOf.set(m.product_id, m.price);
  for (const s of stuck) {
    const cur = priceOf.get(s.product_id);
    const near = (a: number, b: number) => cur != null && Math.abs(a - b) < 0.00005;
    if (s.status === "applying") {
      if (near(cur!, s.new_price)) db.prepare("UPDATE price_changes SET status = 'applied', applied_at = ? WHERE id = ?").run(now(), s.id);
      else db.prepare("UPDATE price_changes SET status = 'error', error = 'Διακόπηκε — δεν εφαρμόστηκε.' WHERE id = ?").run(s.id);
    } else {
      if (near(cur!, s.old_price)) db.prepare("UPDATE price_changes SET status = 'undone', undone_at = ? WHERE id = ?").run(now(), s.id);
      else db.prepare("UPDATE price_changes SET status = 'applied' WHERE id = ?").run(s.id);
    }
  }
  return stuck.length;
}
