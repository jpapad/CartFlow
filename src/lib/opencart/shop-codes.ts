import "server-only";
import { getDb } from "@/lib/db";
import { fetchAllProductCodes } from "./client";

/**
 * Local copy of the shop's product codes (model / sku / status only), refreshed together with
 * the reference data. Used ONLY for a rough "probably exists" hint while working without a
 * connection to the shop. It never decides anything: the real check runs at the bridge right
 * before a product is created.
 */

export type LocalMatch = { productId: number; model: string; sku: string; status: number; via: "exact" | "prefix" };

const META_KEY = "shop_codes_at";

/** Same loose comparison as the online check (case and accents ignored). */
export function looseKey(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("el-GR").trim();
}

export async function syncShopCodes(): Promise<{ count: number; at: string }> {
  const rows = await fetchAllProductCodes();
  const db = getDb();
  const at = new Date().toISOString();
  db.exec("BEGIN");
  try {
    db.exec("DELETE FROM shop_codes");
    const ins = db.prepare("INSERT OR REPLACE INTO shop_codes (product_id, model, sku, status) VALUES (?, ?, ?, ?)");
    for (const r of rows) ins.run(r.product_id, r.model, r.sku, r.status);
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(META_KEY, at);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  index = g.__cartflowShopIndex = null;
  return { count: rows.length, at };
}

/** A product just created by CartFlow: add it so the local list stays current until the next sync. */
export function rememberCreated(productId: number, model: string, sku: string) {
  getDb().prepare("INSERT OR REPLACE INTO shop_codes (product_id, model, sku, status) VALUES (?, ?, ?, 0)").run(productId, model, sku);
  index = g.__cartflowShopIndex = null;
}

export function shopCodesInfo(): { count: number; at: string | null } {
  const db = getDb();
  const count = (db.prepare("SELECT COUNT(*) AS n FROM shop_codes").get() as { n: number }).n;
  const at = (db.prepare("SELECT value FROM meta WHERE key = ?").get(META_KEY) as { value: string } | undefined)?.value ?? null;
  return { count, at };
}

type Row = { product_id: number; model: string; sku: string; status: number };
type Index = { exact: Map<string, Row[]>; prefixed: Map<string, Row[]> };
const g = globalThis as unknown as { __cartflowShopIndex?: Index | null };
let index: Index | null = g.__cartflowShopIndex ?? null;

function getIndex(): Index {
  if (index) return index;
  const exact = new Map<string, Row[]>();
  const prefixed = new Map<string, Row[]>();
  const add = (m: Map<string, Row[]>, k: string, r: Row) => {
    if (!k) return;
    const list = m.get(k);
    if (!list) m.set(k, [r]);
    else if (!list.includes(r)) list.push(r);
  };
  for (const r of getDb().prepare("SELECT product_id, model, sku, status FROM shop_codes").all() as Row[]) {
    for (const v of [r.model, r.sku]) {
      add(exact, looseKey(v), r);
      // "501-TTG02" is also found by its catalogue code "TTG02" (suppliers with invoice prefixes)
      const p = /^\d{1,4}-(.+)$/.exec(v.trim());
      if (p) add(prefixed, looseKey(p[1]), r);
    }
  }
  index = g.__cartflowShopIndex = { exact, prefixed };
  return index;
}

/** Products of the local list that look like this code (empty when the list was never synced). */
export function localMatches(code: string, prefixMatch: boolean): LocalMatch[] {
  const idx = getIndex();
  const k = looseKey(code);
  const out = new Map<number, LocalMatch>();
  for (const r of idx.exact.get(k) ?? []) out.set(r.product_id, { productId: r.product_id, model: r.model, sku: r.sku, status: r.status, via: "exact" });
  if (prefixMatch)
    for (const r of idx.prefixed.get(k) ?? [])
      if (!out.has(r.product_id)) out.set(r.product_id, { productId: r.product_id, model: r.model, sku: r.sku, status: r.status, via: "prefix" });
  return [...out.values()];
}
