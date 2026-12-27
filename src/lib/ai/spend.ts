import "server-only";
import { getDb } from "@/lib/db";
import type { AiUsage } from "@/lib/work/types";

/**
 * Credit meter. Neither the Anthropic API nor Vertex AI has an endpoint for the prepaid balance /
 * remaining credits, so the user types the balance (Claude Console → Billing, or Google Cloud →
 * Billing → Credits) and CartFlow subtracts what its own requests cost since then (computed from each
 * response's usage — see cost.ts). Each provider has its own balance. Requests made outside CartFlow
 * are not seen: re-enter the balance now and then.
 */

export type SpendKind = "product" | "titles" | "logo" | "test";
/** vertex (Claude on Google) and gemini share the Google Cloud balance */
export type SpendProvider = "anthropic" | "vertex" | "gemini";

export function recordSpend(kind: SpendKind, itemId: number | null, model: string, u: AiUsage, provider: SpendProvider = "anthropic") {
  getDb()
    .prepare(
      `INSERT INTO ai_spend (at, kind, item_id, model, input, cache_write, cache_read, output, web_searches, usd, provider)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(new Date().toISOString(), kind, itemId, model, u.input, u.cacheWrite, u.cacheRead, u.output, u.webSearches ?? 0, u.usd, provider);
}

// the Anthropic keys keep their original names (balance already entered before Vertex existed)
const keys = (p: SpendProvider) =>
  p === "anthropic" ? { balance: "credit_balance_usd", at: "credit_balance_at" } : { balance: `credit_balance_usd_${p}`, at: `credit_balance_at_${p}` };

export function setCreditBalance(usd: number, provider: "anthropic" | "vertex" = "anthropic") {
  const db = getDb();
  const at = new Date().toISOString();
  const k = keys(provider);
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(k.balance, String(usd));
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(k.at, at);
}

/** warn below this many products (or below LOW_USD) */
export const LOW_PRODUCTS = 30;
export const LOW_USD = 3;

export type CreditStatus = {
  provider: "anthropic" | "vertex";
  /** null = the user has not entered a balance yet */
  balance: number | null;
  setAt: string | null;
  spentSince: number;
  remaining: number | null;
  /** average cost of one «Δημιουργία με AI» over the last runs (null until there are some) */
  perProduct: number | null;
  productsLeft: number | null;
  low: boolean;
  /** requests since the balance was set whose model has no known price (not in spentSince) */
  unpriced: number;
};

export function creditStatus(provider: "anthropic" | "vertex" = "anthropic"): CreditStatus {
  const db = getDb();
  const get = (k: string) => (db.prepare("SELECT value FROM meta WHERE key = ?").get(k) as { value: string } | undefined)?.value ?? null;
  const k = keys(provider);
  const balanceRaw = get(k.balance);
  const setAt = get(k.at);
  const balance = balanceRaw == null ? null : Number(balanceRaw);

  const since = (setAt ?? "9999") as string;
  const s = db
    .prepare("SELECT COALESCE(SUM(usd), 0) AS spent, SUM(usd IS NULL) AS unpriced FROM ai_spend WHERE at >= ? AND provider IN (?, ?)")
    .get(since, provider, provider === "vertex" ? "gemini" : provider) as { spent: number; unpriced: number | null };
  // recent «Δημιουργία με AI» runs (any provider: same model, same price list): the cache makes the
  // 1st of a session dearer, the average covers both
  const recent = db
    .prepare("SELECT usd FROM ai_spend WHERE kind = 'product' AND usd IS NOT NULL AND provider IN (?, ?) ORDER BY id DESC LIMIT 30")
    .all(provider, provider === "vertex" ? "gemini" : provider) as { usd: number }[];
  const perProduct = recent.length >= 3 ? recent.reduce((a, r) => a + r.usd, 0) / recent.length : null;

  const remaining = balance == null ? null : Math.round((balance - s.spent) * 100) / 100;
  const productsLeft = remaining == null || perProduct == null ? null : Math.max(0, Math.floor(remaining / perProduct));
  return {
    provider,
    balance,
    setAt,
    spentSince: Math.round(s.spent * 100) / 100,
    remaining,
    perProduct: perProduct == null ? null : Math.round(perProduct * 1000) / 1000,
    productsLeft,
    low: remaining != null && (remaining < LOW_USD || (productsLeft != null && productsLeft < LOW_PRODUCTS)),
    unpriced: s.unpriced ?? 0,
  };
}
