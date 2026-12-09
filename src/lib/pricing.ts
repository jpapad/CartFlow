import { z } from "zod";

/**
 * Per-supplier price rule (client + server).
 *
 *   catalogue price ──(×(1+markup))──(×(1+VAT) if the catalogue price is without VAT)──► final price with VAT
 *   final price is rounded, and OpenCart stores   net = final / (1+VAT)
 *
 * Examples
 *   Eleftheriou: price without VAT (cost), +48% markup, VAT 24%:  10,00 → 18,35 final (14,80 net)
 *   Tobaki:      final price with VAT, no markup:                   49,90 → 49,90 final (40,24 net)
 */
export const ROUNDING_OPTIONS = {
  none: "Χωρίς (2 δεκαδικά)",
  "0.05": "Στο πλησιέστερο 0,05",
  "0.10": "Στο πλησιέστερο 0,10",
  "0.50": "Στο πλησιέστερο 0,50",
  "1": "Σε ακέραιο",
  "x.90": "Προς τα πάνω σε ,90 (π.χ. 18,35 → 18,90)",
} as const;
export type Rounding = keyof typeof ROUNDING_OPTIONS;

export const pricingSchema = z.object({
  /** gross = the catalogue shows the final price with VAT; net = without VAT (e.g. purchase price) */
  priceType: z.enum(["gross", "net"]).default("gross"),
  markupPct: z.number().min(-90).max(1000).default(0),
  vatPct: z.number().min(0).max(50).default(24),
  rounding: z.enum(Object.keys(ROUNDING_OPTIONS) as [Rounding, ...Rounding[]]).default("none"),
});
export type PricingRule = z.infer<typeof pricingSchema>;
export const DEFAULT_PRICING: PricingRule = { priceType: "gross", markupPct: 0, vatPct: 24, rounding: "none" };

const r2 = (n: number) => Math.round(n * 100) / 100;
const r4 = (n: number) => Math.round(n * 10000) / 10000;

export function roundGross(g: number, mode: Rounding): number {
  switch (mode) {
    case "0.05":
      return r2(Math.round(g / 0.05) * 0.05);
    case "0.10":
      return r2(Math.round(g / 0.1) * 0.1);
    case "0.50":
      return r2(Math.round(g / 0.5) * 0.5);
    case "1":
      return Math.round(g);
    case "x.90":
      return r2(Math.ceil(r2(g) - 0.9) + 0.9);
    default:
      return r2(g);
  }
}

/** Catalogue price → { gross (final, rounded), net (for OpenCart) } */
export function computePrice(catalogue: number, rule: PricingRule): { gross: number; net: number } {
  const vat = 1 + rule.vatPct / 100;
  let g = catalogue * (1 + rule.markupPct / 100);
  if (rule.priceType === "net") g *= vat;
  const gross = roundGross(g, rule.rounding);
  return { gross, net: r4(gross / vat) };
}

export function grossToNet(gross: number, vatPct: number): number {
  return r4(gross / (1 + vatPct / 100));
}
export function netToGross(net: number, vatPct: number): number {
  return r2(net * (1 + vatPct / 100));
}

/** "12,50 €", "€ 1.234,50", "12.5" → 12.5 / 1234.5 (as printed). */
/** Any amount text ("1.234,50", "18.20", "18,2") → the catalogue style "1234,50"; null if none. */
export function formatPriceRaw(t: string): string | null {
  const n = parsePrice(t);
  return n == null ? null : n.toFixed(2).replace(".", ",");
}

export function parsePrice(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = raw.replace(/\s/g, "").match(/\d[\d.,]*/);
  if (!m) return null;
  let s = m[0].replace(/[.,]$/, "");
  if (s.includes(",") && s.includes(".")) {
    s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (s.includes(",")) {
    s = /,\d{1,2}$/.test(s) ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, "");
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Human description of a rule, e.g. "χωρίς ΦΠΑ +48% κέρδος +24% ΦΠΑ, ,90". */
export function describeRule(rule: PricingRule): string {
  const parts = [rule.priceType === "gross" ? "τελική με ΦΠΑ" : "χωρίς ΦΠΑ"];
  if (rule.markupPct) parts.push(`${rule.markupPct > 0 ? "+" : ""}${rule.markupPct}% κέρδος`);
  if (rule.priceType === "net") parts.push(`+${rule.vatPct}% ΦΠΑ`);
  if (rule.rounding !== "none") parts.push(`στρογγ. ${rule.rounding}`);
  return parts.join(" · ");
}

/** Deterministic "1.234,50 €" (not toLocaleString: Node and browser ICU can differ → hydration errors). */
export function formatEur(n: number | null | undefined, withSymbol = true): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const [i, d] = Math.abs(n).toFixed(2).split(".");
  const s = `${n < 0 ? "−" : ""}${i.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${d}`;
  return withSymbol ? `${s} €` : s;
}

/** "+12,3%" / "−4,0%" */
export function formatPct(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(1).replace(".", ",")}%`;
}
