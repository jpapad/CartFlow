import "server-only";
import { getDb } from "@/lib/db";
import { BridgeError, setProductPriceTax } from "@/lib/opencart/client";
import { getCachedReference } from "@/lib/opencart/reference-cache";
import { vatPercent } from "./compose";

/**
 * Products CartFlow sent WITH a tax class by mistake (the price was stored without VAT and the shop
 * adds the class's taxes, incl. a fixed 2 € eco tax). The shop keeps final prices with no class, so
 * the fix sets price = price × (1 + VAT) and tax class = none — approved exception: only these two
 * columns, only CartFlow's own products, conditional on both still being what CartFlow sent, with undo.
 * The draft (fields_json) is kept in step with the shop so it always shows the current state.
 */

export type TaxFixCandidate = {
  itemId: number;
  fromPrice: number;
  fromTax: number;
  toPrice: number;
  vatPct: number;
};
export type TaxFixOutcome = { itemId: number; ok: boolean; message?: string; fatal?: boolean };

type Target = { itemId: number; productId: number; model: string; price: number; tax: number };

function target(itemId: number): Target | null {
  const r = getDb()
    .prepare(
      `SELECT w.item_id, w.oc_product_id, COALESCE(sc.model, i.oc_code, i.code) AS model,
              json_extract(w.fields_json, '$.price') AS price, COALESCE(json_extract(w.fields_json, '$.tax_class_id'), 0) AS tax
       FROM item_work w
       JOIN scan_items i ON i.id = w.item_id
       LEFT JOIN shop_codes sc ON sc.product_id = w.oc_product_id
       WHERE w.item_id = ? AND w.send_status = 'sent' AND w.oc_product_id IS NOT NULL`,
    )
    .get(itemId) as { item_id: number; oc_product_id: number; model: string; price: number | null; tax: number } | undefined;
  if (!r || r.price == null) return null;
  return { itemId: r.item_id, productId: r.oc_product_id, model: r.model, price: Number(r.price), tax: Number(r.tax) };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Sent items that still have a tax class (as CartFlow knows them), with the corrected price. */
export function taxFixCandidates(): Map<number, TaxFixCandidate> {
  const ref = getCachedReference()?.data ?? null;
  const rows = getDb()
    .prepare(
      `SELECT item_id, json_extract(fields_json, '$.price') AS price, json_extract(fields_json, '$.tax_class_id') AS tax
       FROM item_work
       WHERE send_status = 'sent' AND oc_product_id IS NOT NULL
         AND COALESCE(json_extract(fields_json, '$.tax_class_id'), 0) > 0 AND json_extract(fields_json, '$.price') > 0`,
    )
    .all() as { item_id: number; price: number; tax: number }[];
  const out = new Map<number, TaxFixCandidate>();
  for (const r of rows) {
    const vat = vatPercent(ref, Number(r.tax));
    out.set(r.item_id, { itemId: r.item_id, fromPrice: Number(r.price), fromTax: Number(r.tax), toPrice: round2(Number(r.price) * (1 + vat / 100)), vatPct: vat });
  }
  return out;
}

/** Latest applied fix per item (for the undo button). */
export function taxFixUndoIds(): Map<number, number> {
  const rows = getDb()
    .prepare(
      `SELECT item_id, id, status FROM tax_fixes t
       WHERE id = (SELECT MAX(id) FROM tax_fixes x WHERE x.item_id = t.item_id AND x.status IN ('applied','undone'))`,
    )
    .all() as { item_id: number; id: number; status: string }[];
  return new Map(rows.filter((r) => r.status === "applied").map((r) => [r.item_id, r.id]));
}

function log(t: Target, toPrice: number, toTax: number, status: string, error: string | null) {
  getDb()
    .prepare(
      `INSERT INTO tax_fixes (item_id, product_id, model, from_price, from_tax, to_price, to_tax, status, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(t.itemId, t.productId, t.model, t.price, t.tax, toPrice, toTax, status, error, new Date().toISOString());
}

function setDraft(itemId: number, price: number, tax: number) {
  getDb()
    .prepare("UPDATE item_work SET fields_json = json_set(fields_json, '$.price', ?, '$.tax_class_id', CASE WHEN ? > 0 THEN ? ELSE json('null') END) WHERE item_id = ?")
    .run(price, tax, tax, itemId);
}

const FATAL = ["price_update_disabled", "unknown_action", "unauthorized", "forbidden", "network", "timeout", "bad_response", "not_configured"];

function message(e: unknown): { code: string; text: string } {
  if (e instanceof BridgeError) {
    if (e.code === "price_update_disabled")
      return { code: e.code, text: "Η γέφυρα δεν επιτρέπει αλλαγές τιμών. Χρειάζεται νέο zip με --allow-price-update (γέφυρα 2.8)." };
    if (e.code === "unknown_action")
      return { code: e.code, text: "Η γέφυρα στο e-shop είναι παλιά έκδοση. Ανέβασε τη γέφυρα 2.8 για τη διόρθωση ΦΠΑ." };
    if (e.code === "not_found") return { code: e.code, text: "Το προϊόν δεν βρέθηκε στο e-shop (ίσως διαγράφηκε)." };
    if (e.code === "model_mismatch") return { code: e.code, text: "Ο κωδικός του προϊόντος στο e-shop έχει αλλάξει — δεν έγινε τίποτα." };
    if (e.code === "price_tax_changed") {
      const m = e.message.match(/now price ([\d.]+), tax class (\d+)/);
      const now = m ? ` (τώρα ${fmt(Number(m[1]))}, κλάση ${m[2] === "0" ? "καμία" : `#${m[2]}`})` : "";
      return { code: e.code, text: `Η τιμή ή η κλάση άλλαξε στο e-shop${now} — δεν έγινε τίποτα, διόρθωσέ το στο admin.` };
    }
    return { code: e.code, text: e.message };
  }
  return { code: "error", text: e instanceof Error ? e.message : String(e) };
}

/** Fixes the given items one by one. Stops early if the bridge refuses the action altogether. */
export async function fixTax(itemIds: number[]): Promise<TaxFixOutcome[]> {
  const cands = taxFixCandidates();
  const out: TaxFixOutcome[] = [];
  for (const id of itemIds) {
    const t = target(id);
    const c = cands.get(id);
    if (!t) {
      out.push({ itemId: id, ok: false, message: "Δεν είναι προϊόν που δημιούργησε το CartFlow." });
      continue;
    }
    if (!c) {
      out.push({ itemId: id, ok: true, message: "Δεν έχει φορολογική κλάση — τίποτα να διορθωθεί." });
      continue;
    }
    if (c.vatPct <= 0 || c.toPrice <= c.fromPrice) {
      out.push({ itemId: id, ok: false, message: "Η κλάση δεν έχει ποσοστό ΦΠΑ — δεν έγινε τίποτα." });
      continue;
    }
    try {
      await setProductPriceTax({ productId: t.productId, model: t.model, fromPrice: t.price, fromTaxClassId: t.tax, toPrice: c.toPrice, toTaxClassId: 0 });
      log(t, c.toPrice, 0, "applied", null);
      setDraft(id, c.toPrice, 0);
      out.push({ itemId: id, ok: true, message: `${fmt(t.price)} → ${fmt(c.toPrice)}, χωρίς κλάση` });
    } catch (e) {
      const m = message(e);
      log(t, c.toPrice, 0, "failed", m.text);
      const fatal = !(e instanceof BridgeError) || FATAL.includes(m.code);
      out.push({ itemId: id, ok: false, message: m.text, fatal });
      if (fatal) break;
    }
  }
  return out;
}

/** Reverts one applied fix (price and tax class back), only if the shop still has the fixed values. */
export async function undoTaxFix(fixId: number): Promise<TaxFixOutcome> {
  const f = getDb().prepare("SELECT * FROM tax_fixes WHERE id = ?").get(fixId) as
    | { id: number; item_id: number; product_id: number; model: string; from_price: number; from_tax: number; to_price: number; to_tax: number; status: string }
    | undefined;
  if (!f || f.status !== "applied") return { itemId: f?.item_id ?? 0, ok: false, message: "Δεν υπάρχει διόρθωση για αναίρεση." };
  const t = target(f.item_id);
  if (!t || t.productId !== f.product_id) return { itemId: f.item_id, ok: false, message: "Δεν είναι προϊόν του CartFlow." };
  try {
    await setProductPriceTax({
      productId: f.product_id,
      model: f.model,
      fromPrice: f.to_price,
      fromTaxClassId: f.to_tax,
      toPrice: f.from_price,
      toTaxClassId: f.from_tax,
    });
  } catch (e) {
    return { itemId: f.item_id, ok: false, message: message(e).text };
  }
  getDb().prepare("UPDATE tax_fixes SET status = 'undone', undone_at = ? WHERE id = ?").run(new Date().toISOString(), f.id);
  setDraft(f.item_id, f.from_price, f.from_tax);
  return { itemId: f.item_id, ok: true };
}

const fmt = (n: number) => `${n.toFixed(2).replace(".", ",")} €`;
