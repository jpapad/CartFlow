import "server-only";
import { getDb } from "@/lib/db";
import { getCachedReference } from "@/lib/opencart/reference-cache";
import type { ReferenceData } from "@/lib/opencart/types";
import { activationStates } from "@/lib/work/activation";
import { quantityStates } from "@/lib/work/stock";

/**
 * «Αναφορά αποστολής»: products CartFlow created in the shop, as CartFlow knows them
 * (sent log + its own later changes: status, quantity, VAT fix). Nothing is read from the shop.
 */

export type SentReportRow = {
  itemId: number;
  productId: number;
  model: string;
  name: string;
  /** final price the customer pays (VAT included; with a tax class: price + its taxes) */
  finalPrice: number | null;
  manufacturer: string | null;
  categories: string[];
  quantity: number | null;
  active: boolean;
  sentAt: string;
  supplier: string;
  catalogue: string;
  imageId: number | null;
};

export type SentReportFilter = { from?: string; to?: string; itemIds?: number[] };

const TZ = "Europe/Athens";

/** YYYY-MM-DD of an ISO timestamp in Greek time */
export function athensDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

export function athensDateTime(iso: string): string {
  return new Intl.DateTimeFormat("el-GR", { timeZone: TZ, dateStyle: "short", timeStyle: "short" }).format(new Date(iso));
}

export function sentReport(filter: SentReportFilter): SentReportRow[] {
  const rows = getDb()
    .prepare(
      `SELECT w.item_id, w.oc_product_id, w.sent_at, w.fields_json,
              COALESCE(sc.model, i.oc_code, i.code) AS model, i.title,
              s.file_name, COALESCE(sp.name, s.supplier_id) AS supplier,
              (SELECT im.id FROM item_images im WHERE im.item_id = w.item_id AND im.approved = 1 ORDER BY im.sort, im.id LIMIT 1) AS image_id
       FROM item_work w
       JOIN scan_items i ON i.id = w.item_id
       JOIN scans s ON s.id = i.scan_id
       LEFT JOIN suppliers sp ON sp.id = s.supplier_id
       LEFT JOIN shop_codes sc ON sc.product_id = w.oc_product_id
       WHERE w.send_status = 'sent' AND w.oc_product_id IS NOT NULL AND w.sent_at IS NOT NULL
       ORDER BY w.sent_at, w.item_id`,
    )
    .all() as {
    item_id: number;
    oc_product_id: number;
    sent_at: string;
    fields_json: string;
    model: string;
    title: string;
    file_name: string;
    supplier: string;
    image_id: number | null;
  }[];

  const only = filter.itemIds?.length ? new Set(filter.itemIds) : null;
  const picked = rows.filter((r) => {
    if (only) return only.has(r.item_id);
    const d = athensDate(r.sent_at);
    return (!filter.from || d >= filter.from) && (!filter.to || d <= filter.to);
  });
  if (!picked.length) return [];

  const ref = getCachedReference()?.data ?? null;
  const lang = ref?.default_language_id ?? ref?.languages[0]?.language_id ?? 1;
  const catName = new Map((ref?.categories ?? []).filter((c) => c.language_id === lang).map((c) => [c.category_id, c.path]));
  const mfrName = new Map((ref?.manufacturers ?? []).map((m) => [m.manufacturer_id, m.name]));
  const active = activationStates();
  const qty = quantityStates();

  return picked.map((r) => {
    let f: { name?: string; price?: number; tax_class_id?: number | null; manufacturer_id?: number | null; category_ids?: number[] } = {};
    try {
      f = JSON.parse(r.fields_json);
    } catch {}
    return {
      itemId: r.item_id,
      productId: r.oc_product_id,
      model: r.model,
      name: f.name || r.title,
      finalPrice: finalPrice(f.price ?? null, f.tax_class_id ?? null, ref),
      manufacturer: f.manufacturer_id ? (mfrName.get(f.manufacturer_id) ?? `#${f.manufacturer_id}`) : null,
      categories: (f.category_ids ?? []).map((id) => catName.get(id) ?? `#${id}`),
      quantity: qty.get(r.item_id)?.quantity ?? null,
      active: active.get(r.item_id)?.active ?? false,
      sentAt: r.sent_at,
      supplier: r.supplier,
      catalogue: r.file_name,
      imageId: r.image_id,
    };
  });
}

function finalPrice(price: number | null, taxClassId: number | null, ref: ReferenceData | null): number | null {
  if (price == null) return null;
  if (!taxClassId) return round2(price);
  const rates = ref?.tax_classes.find((t) => t.tax_class_id === taxClassId)?.rates ?? [];
  const pct = rates.filter((x) => x.type === "P").reduce((a, x) => a + x.rate, 0);
  const fixed = rates.filter((x) => x.type === "F").reduce((a, x) => a + x.rate, 0);
  return round2(price * (1 + pct / 100) + fixed);
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Report filter from the URL: ?items=1,2,3 or ?from=YYYY-MM-DD&to=YYYY-MM-DD (default: today). */
export function reportFilter(sp: Record<string, string | string[] | undefined>): SentReportFilter & { label: string } {
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const ids = one("items")
    .split(",")
    .map((x) => Number(x))
    .filter((n) => Number.isInteger(n) && n > 0)
    .slice(0, 2000);
  if (ids.length) return { itemIds: ids, label: "Αποστολή" };
  const date = /^\d{4}-\d{2}-\d{2}$/;
  const today = athensDate(new Date().toISOString());
  const from = date.test(one("from")) ? one("from") : today;
  const to = date.test(one("to")) ? one("to") : from > today ? from : today;
  return { from, to, label: from === to ? fmtDay(from) : `${fmtDay(from)} – ${fmtDay(to)}` };
}

const fmtDay = (d: string) => d.split("-").reverse().join("/");
