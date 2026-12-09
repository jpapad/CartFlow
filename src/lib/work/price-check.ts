import { computePrice, parsePrice, type PricingRule } from "@/lib/pricing";
import type { SupplierPrice } from "./types";

/**
 * Price sanity check before a product is sent. Compares the final price (what the customer pays)
 * with what the supplier's pricing rule gives for the catalogue price and the supplier-site price.
 *
 *   error → blocks sending (price missing/0, below cost, probable decimal-point mistake)
 *   warn  → shown, and asked again before a real batch run
 */
export type PriceCheckLevel = "ok" | "warn" | "error";
export type PriceRef = { label: string; amount: number; gross: number };
export type PriceCheck = {
  level: PriceCheckLevel;
  /** final price with VAT that the customer will pay (null = no price) */
  final: number | null;
  refs: PriceRef[];
  notes: { level: "warn" | "error"; text: string }[];
};

/** below this realised markup (on cost incl. VAT) the price is flagged as "very low margin" */
const MIN_MARGIN_PCT = 10;
/** difference from the rule that is accepted as rounding noise */
const TOLERANCE_PCT = 2;
const TOLERANCE_EUR = 0.1;
/** final/expected ratio beyond which it is almost surely a decimal-point mistake */
const DECIMAL_RATIO = 4;

const eur = (n: number) => `${n.toFixed(2).replace(".", ",")} €`;
const pct = (n: number) => `${n > 0 ? "+" : ""}${Math.round(n)}%`;

export function checkPrice(input: {
  /** final price with VAT as it will be stored/shown (null if missing) */
  final: number | null;
  catalogueRaw: string | null;
  supplierPrice: SupplierPrice | null;
  rule: PricingRule;
  /** price typed by hand in the catalogue table (final, with VAT) */
  override: number | null;
}): PriceCheck {
  const { final, rule } = input;
  const notes: PriceCheck["notes"] = [];
  const refs: PriceRef[] = [];

  const cat = parsePrice(input.catalogueRaw);
  if (cat != null && cat > 0) refs.push({ label: "Κατάλογος", amount: cat, gross: computePrice(cat, rule).gross });

  const sp = input.supplierPrice;
  // For a net (wholesale) rule only a logged-in "χωρίς ΦΠΑ"/shown price is the cost; a guest page shows retail.
  const siteAmount = sp ? parsePrice(rule.priceType === "net" && sp.exTax ? sp.exTax : (sp.raw ?? sp.exTax)) : null;
  const siteReliable = !!sp && (rule.priceType === "gross" || sp.loggedIn || !!sp.exTax);
  if (siteAmount != null && siteAmount > 0)
    refs.push({
      label: siteReliable ? "Site προμηθευτή" : "Site προμηθευτή (χωρίς σύνδεση)",
      amount: siteAmount,
      gross: computePrice(siteAmount, rule).gross,
    });

  if (final == null || final <= 0) {
    notes.push({ level: "error", text: final == null ? "Δεν υπάρχει τιμή." : "Η τιμή είναι 0." });
    return { level: "error", final, refs, notes };
  }

  // The reference that defines the price: catalogue first, else a reliable site price.
  const main = refs.find((r) => r.label === "Κατάλογος") ?? (siteReliable ? refs[0] : undefined);

  if (main) {
    const diff = final - main.gross;
    const diffPct = (diff / main.gross) * 100;
    const ratio = final / main.gross;
    if (ratio >= DECIMAL_RATIO || ratio <= 1 / DECIMAL_RATIO)
      notes.push({
        level: "error",
        text: `Η τιμή ${eur(final)} είναι ${ratio >= 1 ? `${ratio.toFixed(1)}× μεγαλύτερη` : `${(1 / ratio).toFixed(1)}× μικρότερη`} από αυτή του κανόνα (${eur(main.gross)} από ${main.label.toLowerCase()} ${eur(main.amount)}) — πιθανό λάθος υποδιαστολής.`,
      });
    else if (Math.abs(diff) > TOLERANCE_EUR && Math.abs(diffPct) > TOLERANCE_PCT)
      notes.push({
        level: "warn",
        text: `${input.override != null ? "Χειροκίνητη τιμή" : "Η τιμή"} ${eur(final)} διαφέρει ${pct(diffPct)} από τον κανόνα του προμηθευτή (${eur(main.gross)} από ${main.label.toLowerCase()} ${eur(main.amount)}).`,
      });
  } else if (refs.length) {
    notes.push({
      level: "warn",
      text: `Η τιμή του site (${eur(refs[0].amount)}) διαβάστηκε χωρίς σύνδεση — μάλλον λιανική, όχι χονδρική· έλεγξε την τιμή με το μάτι.`,
    });
  } else {
    notes.push({ level: "warn", text: "Δεν υπάρχει τιμή καταλόγου ή site για σύγκριση — έλεγξε την τιμή με το μάτι." });
  }

  // Wholesale rule: the catalogue/site amount is our cost → never sell at or below cost.
  if (rule.priceType === "net") {
    const cost = refs.find((r) => r.label === "Κατάλογος")?.amount ?? (siteReliable ? siteAmount : null);
    if (cost != null && cost > 0) {
      const costGross = cost * (1 + rule.vatPct / 100);
      const margin = (final / costGross - 1) * 100;
      if (margin < 0)
        notes.push({ level: "error", text: `Κάτω από το κόστος: ${eur(final)} < ${eur(costGross)} (κόστος ${eur(cost)} + ΦΠΑ).` });
      else if (margin < MIN_MARGIN_PCT)
        notes.push({ level: "warn", text: `Πολύ μικρό περιθώριο: ${pct(margin)} πάνω από το κόστος με ΦΠΑ (${eur(costGross)}).` });
    }
  }

  // Catalogue and supplier site disagree → one of them is out of date.
  const c = refs.find((r) => r.label === "Κατάλογος");
  const s = refs.find((r) => r.label.startsWith("Site"));
  if (c && s && siteReliable) {
    const d = ((s.amount - c.amount) / c.amount) * 100;
    if (Math.abs(d) > 10)
      notes.push({
        level: "warn",
        text: `Κατάλογος (${eur(c.amount)}) και site προμηθευτή (${eur(s.amount)}) διαφέρουν ${pct(d)} — ποια τιμή ισχύει;`,
      });
  }

  const level: PriceCheckLevel = notes.some((n) => n.level === "error") ? "error" : notes.length ? "warn" : "ok";
  return { level, final, refs, notes };
}
