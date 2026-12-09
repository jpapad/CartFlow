import "server-only";
import { getDb } from "@/lib/db";
import type { ReferenceData } from "@/lib/opencart/types";
import { computePrice, netToGross, parsePrice, type PricingRule } from "@/lib/pricing";
import { vatPercent } from "@/lib/work/compose";
import { localMatches, type LocalMatch } from "@/lib/opencart/shop-codes";
import type { Decision, OcStatus, ScanItem } from "./types";

/**
 * View-model for the results table of a catalogue: every detected line with
 * PDF price → final price (supplier rule), the e-shop price/offer and the difference.
 */

export type ResultMatch = {
  productId: number;
  model: string;
  name: string | null;
  status: number;
  /** stored net price, if the bridge returned it (≥ 2.1) */
  net: number | null;
  vatPct: number;
  gross: number | null;
  specialGross: number | null;
  specialEnd: string | null;
};

export type LastChange = { id: number; status: string; oldGross: number; newGross: number; error: string | null; at: string };

export type ResultRow = {
  id: number;
  code: string;
  /** code in the shop: the matched model for existing lines, the chosen/suggested full code for new ones */
  shopCode: string | null;
  shopCodeSet: boolean;
  title: string;
  context: string;
  pages: number[];
  source: "pdf" | "manual";
  priceRaw: string | null;
  /** price parsed from the PDF */
  catalogue: number | null;
  /** final price with VAT from the supplier rule */
  computed: number | null;
  override: number | null;
  /** override ?? computed */
  final: number | null;
  ocStatus: OcStatus;
  decision: Decision;
  selected: boolean;
  sendStatus: string | null;
  matches: ResultMatch[];
  /** exact single match with known price: the only case a price change is allowed */
  priceTarget: ResultMatch | null;
  diff: number | null;
  diffPct: number | null;
  lastChange: LastChange | null;
  otherScans: ScanItem["otherScans"];
  group: "new" | "exists" | "uncertain";
  /** not checked online yet: what the local copy of the shop's codes says (rough hint only) */
  local: LocalMatch[];
};

export function buildResults(items: ScanItem[], rule: PricingRule | null, ref: ReferenceData | null, prefixMatch = false): ResultRow[] {
  const db = getDb();
  const sends = new Map(
    (
      db
        .prepare(
          `SELECT w.item_id, w.send_status FROM item_work w JOIN scan_items i ON i.id = w.item_id
           WHERE i.scan_id = ?`,
        )
        .all(items[0]?.scanId ?? "") as { item_id: number; send_status: string }[]
    ).map((r) => [r.item_id, r.send_status]),
  );
  const changes = new Map<number, LastChange>();
  for (const c of db
    .prepare(
      `SELECT id, item_id, status, old_price, new_price, vat_pct, error, created_at FROM price_changes
       WHERE scan_id = ? ORDER BY id`,
    )
    .all(items[0]?.scanId ?? "") as {
    id: number;
    item_id: number;
    status: string;
    old_price: number;
    new_price: number;
    vat_pct: number;
    error: string | null;
    created_at: string;
  }[]) {
    changes.set(c.item_id, {
      id: c.id,
      status: c.status,
      oldGross: netToGross(c.old_price, c.vat_pct),
      newGross: netToGross(c.new_price, c.vat_pct),
      error: c.error,
      at: c.created_at,
    });
  }

  return items.map((i) => {
    const catalogue = parsePrice(i.priceRaw);
    const computed = catalogue != null && rule ? computePrice(catalogue, rule).gross : null;
    const final = i.priceOverride ?? computed;
    const matches: ResultMatch[] = i.ocMatches.map((m) => {
      const vat = vatPercent(ref, m.tax_class_id);
      return {
        productId: m.product_id,
        model: m.model,
        name: m.name,
        status: m.status,
        net: m.price ?? null,
        vatPct: vat,
        gross: m.price != null ? netToGross(m.price, vat) : null,
        specialGross: m.special ? netToGross(m.special.price, vat) : null,
        specialEnd: m.special?.date_end ?? null,
      };
    });
    const priceTarget = i.ocStatus === "exists" && matches.length === 1 && matches[0].net != null ? matches[0] : null;
    const diff = priceTarget && final != null ? Math.round((final - priceTarget.gross!) * 100) / 100 : null;
    const diffPct = diff != null && priceTarget!.gross! > 0 ? (diff / priceTarget!.gross!) * 100 : null;
    const group: ResultRow["group"] =
      i.ocStatus === "new" ? "new" : i.ocStatus === "exists" && matches.length === 1 ? "exists" : "uncertain";
    return {
      id: i.id,
      code: i.code,
      shopCode: priceTarget?.model ?? (matches.length === 1 ? matches[0].model : null) ?? i.ocCode ?? i.ocCodeHint,
      shopCodeSet: i.ocCode != null,
      title: i.title,
      context: i.context,
      pages: i.pages,
      source: i.source,
      priceRaw: i.priceRaw,
      catalogue,
      computed,
      override: i.priceOverride,
      final,
      ocStatus: i.ocStatus,
      decision: i.decision,
      selected: i.selected,
      sendStatus: sends.get(i.id) ?? null,
      matches,
      priceTarget,
      diff,
      diffPct,
      lastChange: changes.get(i.id) ?? null,
      otherScans: i.otherScans,
      group,
      local: i.ocStatus === "unchecked" ? localMatches(i.code, prefixMatch) : [],
    };
  });
}
