import "server-only";
import type { SupplierPrice } from "./types";
import { sanitizeDescription } from "@/lib/ai/sanitize";
import { approvedJpegs } from "@/lib/images/store";
import { getCachedReference } from "@/lib/opencart/reference-cache";
import type { CreateProductPayload, ReferenceData } from "@/lib/opencart/types";
import { getItem, getScan } from "@/lib/scans/repository";
import type { ScanItem } from "@/lib/scans/types";
import { detectManufacturer, nameKey, type ManufacturerHint } from "@/lib/suppliers/manufacturer";
import { getSupplier } from "@/lib/suppliers/repository";
import type { SupplierProfile } from "@/lib/suppliers/schema";
import { computePrice, grossToNet, parsePrice } from "@/lib/pricing";
import { getWork } from "./repository";
import { checkPrice, type PriceCheck } from "./price-check";
import { baseTitle } from "./title";
import { productFieldsSchema, type AiResult, type ProductFieldsDraft } from "./types";

export { parsePrice } from "@/lib/pricing";

/** Sum of percentage rates of a tax class (Greek VAT is one 24% rate). */
/** "ΦΠΑ(24.0%) 24% + Eco Tax (-2.00) 2,00 €" — every rate of a tax class, as OpenCart applies them. */
export function taxRatesText(ref: ReferenceData | null, taxClassId: number): string {
  const tc = ref?.tax_classes.find((t) => t.tax_class_id === taxClassId);
  if (!tc) return "άγνωστοι φόροι";
  return tc.rates.map((r) => (r.type === "F" ? `${r.name} ${r.rate.toFixed(2).replace(".", ",")} €` : `${r.name} ${r.rate}%`)).join(" + ");
}

export function vatPercent(ref: ReferenceData | null, taxClassId: number | null | undefined): number {
  if (!ref || !taxClassId) return 0;
  const tc = ref.tax_classes.find((t) => t.tax_class_id === taxClassId);
  return (tc?.rates ?? []).filter((r) => r.type === "P").reduce((a, r) => a + r.rate, 0);
}

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function defaultLanguageId(ref: ReferenceData): number {
  return ref.default_language_id ?? ref.languages[0]?.language_id ?? 1;
}

/** Manufacturer found in the catalogue title — only for suppliers set to "from the title". */
export function manufacturerHint(item: ScanItem, profile: SupplierProfile, ref: ReferenceData | null): ManufacturerHint | null {
  if (profile.manufacturerSource !== "title") return null;
  const options = (ref?.manufacturers ?? []).map((m) => ({ id: m.manufacturer_id, label: m.name }));
  return detectManufacturer(item.title, options, profile.manufacturerAliases);
}

/**
 * The word after " - " at the end of the title: the supplier's fixed suffix if it has one (e.g. TOBAKI),
 * otherwise the product's manufacturer/brand (e.g. MTX, FEDERAL, ASPIRA).
 */
/** Manufacturers that never appear as the title suffix (compared with nameKey). */
const HIDDEN_SUFFIX = new Set(["OEM"]);

export function titleSuffixFor(item: ScanItem, profile: SupplierProfile, ref: ReferenceData | null, manufacturerId: number | null | undefined): string {
  if (profile.titleSuffix.trim()) return profile.titleSuffix.trim();
  const byId = manufacturerId ? ref?.manufacturers.find((m) => m.manufacturer_id === manufacturerId)?.name : null;
  const name = byId ?? manufacturerHint(item, profile, ref)?.name ?? null;
  // generic «OEM» is not shown in the title (owner's choice)
  return name && !HIDDEN_SUFFIX.has(nameKey(name)) ? name.trim().toLocaleUpperCase("en") : "";
}

/** Catalogue words the supplier uses for this manufacturer (aliases, e.g. «TW» for TAIWAN): not part of the title. */
export function titleDropWords(profile: SupplierProfile, manufacturerId: number | null | undefined): string[] {
  return manufacturerId ? profile.manufacturerAliases.filter((a) => a.manufacturerId === manufacturerId).map((a) => a.word) : [];
}

/** Suffix + alias words to drop, loading everything from the item id (null if the item/supplier is gone). */
export function titleRuleForItem(itemId: number): { suffix: string; drop: string[] } | null {
  const item = getItem(itemId);
  const supplier = item ? getSupplier(getScan(item.scanId)?.supplierId ?? "") : null;
  if (!item || !supplier) return null;
  const ref = getCachedReference()?.data ?? null;
  const mid = getWork(itemId).fields.manufacturer_id ?? null;
  return { suffix: titleSuffixFor(item, supplier.profile, ref, mid), drop: titleDropWords(supplier.profile, mid) };
}

/** Same, suffix only. */
export function titleSuffixForItem(itemId: number): string | null {
  return titleRuleForItem(itemId)?.suffix ?? null;
}

/** Initial draft from catalogue + supplier profile (no AI). */
export type SupplierPriceHint = {
  /** the amount taken from the supplier page and what it is ("χωρίς ΦΠΑ" line or the shown price) */
  raw: string;
  kind: "exTax" | "shown";
  /** final price with VAT after the supplier's pricing rule, and the net value stored in OpenCart */
  gross: number;
  net: number;
};

/**
 * Price from the supplier's product page, run through the same pricing rule as a catalogue price.
 * A "χωρίς ΦΠΑ" line is preferred when the rule starts from net prices.
 */
export function supplierPriceHint(
  sp: SupplierPrice | null,
  profile: SupplierProfile,
  ref: ReferenceData | null,
  taxClassId: number | null | undefined = profile.defaultTaxClassId,
): SupplierPriceHint | null {
  if (!sp) return null;
  const pick: [string | null, "exTax" | "shown"] =
    profile.pricing.priceType === "net" && sp.exTax ? [sp.exTax, "exTax"] : sp.raw ? [sp.raw, "shown"] : [sp.exTax, "exTax"];
  const amount = parsePrice(pick[0]);
  if (amount == null) return null;
  const gross = computePrice(amount, profile.pricing).gross;
  const ocVat = taxClassId ? vatPercent(ref, taxClassId) : 0;
  return { raw: pick[0]!, kind: pick[1], gross, net: Math.round(grossToNet(gross, ocVat) * 10000) / 10000 };
}

export function initialFields(item: ScanItem, profile: SupplierProfile, ref: ReferenceData | null, sp: SupplierPrice | null = null): ProductFieldsDraft {
  const catalogue = parsePrice(item.priceRaw);
  // Supplier rule → final price with VAT; OpenCart stores the net price of the product's tax class.
  const ocVat = profile.defaultTaxClassId ? vatPercent(ref, profile.defaultTaxClassId) : 0;
  const final =
    item.priceOverride ??
    (catalogue != null ? computePrice(catalogue, profile.pricing).gross : (supplierPriceHint(sp, profile, ref)?.gross ?? null));
  // This shop keeps products WITHOUT a tax class and stores the final price (VAT included):
  // no class → the stored price is the final one; with a class, OpenCart adds that class's taxes.
  const net = final == null ? undefined : grossToNet(final, ocVat);
  // Shop convention «Περιέλιξη PIAGGIO … - MTX» (accents are added by the AI / «Διόρθωση τίτλων»).
  const manufacturerId = (() => {
    const h = manufacturerHint(item, profile, ref);
    return h?.kind === "existing" ? h.id : profile.manufacturerId;
  })();
  const name = item.title.trim()
    ? baseTitle(item.title, titleSuffixFor(item, profile, ref, manufacturerId), titleDropWords(profile, manufacturerId))
    : "";
  return {
    name: name || undefined,
    description: "",
    meta_title: name || undefined,
    meta_description: "",
    meta_keyword: "",
    tag: "",
    seo_keyword: slugify(`${item.title} ${item.code}`).slice(0, 180) || undefined,
    category_ids: profile.defaultCategoryId ? [profile.defaultCategoryId] : [],
    manufacturer_id: manufacturerId,
    tax_class_id: profile.defaultTaxClassId,
    stock_status_id: profile.defaultStockStatusId,
    price: net == null ? undefined : Math.round(net * 10000) / 10000,
    quantity: profile.defaultQuantity ?? 10,
  };
}

/** The draft fields an AI result can fill. */
export const AI_FIELDS = ["name", "description", "meta_title", "meta_description", "meta_keyword", "tag", "seo_keyword", "category_ids"] as const;

/** Applies an AI result on top of the draft (only the text/category fields). */
export function applyAi(fields: ProductFieldsDraft, ai: AiResult): ProductFieldsDraft {
  return {
    ...fields,
    name: ai.name,
    description: ai.description_html,
    meta_title: ai.meta_title,
    meta_description: ai.meta_description,
    meta_keyword: ai.meta_keyword,
    tag: ai.tags,
    seo_keyword: ai.seo_keyword || fields.seo_keyword,
    category_ids: ai.category_ids.length ? ai.category_ids : (fields.category_ids ?? []),
  };
}

export type InsertPreview = {
  ok: boolean;
  problems: string[];
  warnings: string[];
  code: string;
  languages: { id: number; name: string }[];
  categories: { id: number; path: string }[];
  manufacturer: string | null;
  taxClass: string | null;
  stockStatus: string | null;
  priceNet: number | null;
  priceGross: number | null;
  vatPercent: number;
  priceCheck: PriceCheck;
  imageFiles: string[];
  imageSubfolder: string;
  seoKeyword: string | null;
  descriptionHtml: string;
  name: string | null;
  metaTitle: string | null;
  metaDescription: string | null;
};

type Built = { preview: InsertPreview; payload: CreateProductPayload | null };

/** Builds the exact create-product payload + a human-readable preview. Base64 only when withImages. */
export async function buildPayload(itemId: number, opts: { withImages: boolean; dryRun: boolean }): Promise<Built> {
  const problems: string[] = [];
  const warnings: string[] = [];
  const item = getItem(itemId);
  if (!item) throw new Error("Το προϊόν δεν βρέθηκε.");
  const scan = getScan(item.scanId)!;
  const supplier = getSupplier(scan.supplierId);
  if (!supplier) throw new Error("Ο προμηθευτής της σάρωσης δεν υπάρχει πια.");
  const profile = supplier.profile;
  const cached = getCachedReference();
  const ref = cached?.data ?? null;
  const work = getWork(itemId);

  if (!ref) problems.push("Δεν υπάρχουν δεδομένα αναφοράς OpenCart (Σύνδεση OpenCart → Ανανέωση).");
  if (item.ocStatus === "unchecked")
    warnings.push("Ο κωδικός δεν έχει ελεγχθεί ακόμα στο e-shop — ελέγχεται αυτόματα πριν τη δημιουργία· αν υπάρχει, δεν στέλνεται.");
  else if (item.ocStatus !== "new") problems.push(`Ο κωδικός δεν είναι επιβεβαιωμένα ΝΕΟΣ (κατάσταση: ${item.ocStatus}).`);
  const shopCode = item.ocCode ?? item.code;
  if (profile.ocCodePrefix && !item.ocCode)
    problems.push(`Λείπει ο πλήρης κωδικός e-shop (πρόθεμα τιμολογίου-${item.code}, π.χ. 501-TTG02) — συμπλήρωσέ τον στον πίνακα του καταλόγου.`);
  if (shopCode.length > 64) problems.push("Ο κωδικός ξεπερνά τους 64 χαρακτήρες (όριο OpenCart).");
  if (work.sendStatus === "sent") problems.push(`Έχει ήδη σταλεί (product_id ${work.ocProductId}).`);

  const parsed = productFieldsSchema.safeParse(work.fields);
  if (!parsed.success) {
    for (const i of parsed.error.issues) problems.push(`${i.path.join(".") || "πεδία"}: ${i.message}`);
  }
  const f = parsed.success ? parsed.data : null;

  const cats = (f?.category_ids ?? work.fields.category_ids ?? []).map((id) => {
    const c = ref?.categories.find((x) => x.category_id === id && x.language_id === (ref ? defaultLanguageId(ref) : 0)) ??
      ref?.categories.find((x) => x.category_id === id);
    if (!c) problems.push(`Η κατηγορία #${id} δεν υπάρχει στα δεδομένα αναφοράς.`);
    return { id, path: c?.path ?? `#${id}` };
  });

  const vat = vatPercent(ref, f?.tax_class_id ?? null);
  const manufacturer = f?.manufacturer_id ? (ref?.manufacturers.find((m) => m.manufacturer_id === f.manufacturer_id)?.name ?? null) : null;
  if (f?.manufacturer_id && !manufacturer) problems.push(`Ο κατασκευαστής #${f.manufacturer_id} δεν υπάρχει στα δεδομένα αναφοράς.`);
  if (f && !f.manufacturer_id) {
    const h = manufacturerHint(item, profile, ref);
    warnings.push(
      h?.kind === "new"
        ? `Χωρίς κατασκευαστή — ο «${h.name}» του τίτλου δεν υπάρχει στο e-shop (δημιουργία από το βήμα «Κείμενα & τιμή»).`
        : "Χωρίς κατασκευαστή.",
    );
  }
  const taxClass = f?.tax_class_id ? (ref?.tax_classes.find((t) => t.tax_class_id === f.tax_class_id)?.title ?? null) : null;
  if (f?.tax_class_id && !taxClass) problems.push(`Η φορολογική κλάση #${f.tax_class_id} δεν υπάρχει.`);
  // The shop's products have NO tax class and store the final price; a class would add taxes on top.
  if (f?.tax_class_id && taxClass)
    warnings.push(
      `Με φορολογική κλάση «${taxClass}» το e-shop προσθέτει φόρους πάνω στην τιμή (${taxRatesText(ref, f.tax_class_id)}). Τα υπάρχοντα προϊόντα του e-shop δεν έχουν κλάση — αν δεν το θέλεις, βάλε «καμία».`,
    );
  const stockStatus = f?.stock_status_id ? (ref?.stock_statuses.find((s) => s.stock_status_id === f.stock_status_id)?.name ?? null) : null;
  const priceCheck = checkPrice({
    final: f ? Math.round(f.price * (1 + vat / 100) * 100) / 100 : null,
    catalogueRaw: item.priceRaw,
    supplierPrice: work.supplierPrice,
    rule: profile.pricing,
    override: item.priceOverride,
  });
  for (const n of priceCheck.notes) (n.level === "error" ? problems : warnings).push(`Τιμή: ${n.text}`);

  const images = opts.withImages ? await approvedJpegs(itemId) : [];
  const approvedCount = opts.withImages ? images.length : (await approvedJpegs(itemId)).length;
  if (approvedCount === 0) warnings.push("Χωρίς εγκεκριμένη εικόνα — το προϊόν θα δημιουργηθεί χωρίς εικόνα.");
  if (approvedCount > 8) problems.push("Μέχρι 8 εγκεκριμένες εικόνες ανά προϊόν.");
  const base = slugify(shopCode) || "product";
  const imageFiles = Array.from({ length: approvedCount }, (_, i) => (i === 0 ? `${base}.jpg` : `${base}-${i + 1}.jpg`));

  const languages = (ref?.languages ?? []).map((l) => ({ id: l.language_id, name: l.name }));
  if (languages.length > 1) warnings.push(`Το κατάστημα έχει ${languages.length} γλώσσες — το ίδιο (ελληνικό) κείμενο θα μπει σε όλες.`);

  const descriptionHtml = f ? sanitizeDescription(f.description) : "";
  const preview: InsertPreview = {
    ok: problems.length === 0,
    problems,
    warnings,
    code: shopCode,
    languages,
    categories: cats,
    manufacturer,
    taxClass,
    stockStatus,
    priceNet: f?.price ?? null,
    priceGross: f ? Math.round(f.price * (1 + vat / 100) * 100) / 100 : null,
    vatPercent: vat,
    priceCheck,
    imageFiles,
    imageSubfolder: profile.imageSubfolder,
    seoKeyword: f?.seo_keyword ?? null,
    descriptionHtml,
    name: f?.name ?? work.fields.name ?? null,
    metaTitle: f?.meta_title ?? work.fields.meta_title ?? null,
    metaDescription: f?.meta_description ?? work.fields.meta_description ?? null,
  };
  if (!preview.ok || !f || !ref) return { preview, payload: null };

  const payload: CreateProductPayload = {
    model: shopCode,
    sku: shopCode,
    // invoice-prefix suppliers only: lets the bridge refuse the same catalogue code under another prefix
    ...(profile.ocCodePrefix ? { catalog_code: item.code } : {}),
    descriptions: ref.languages.map((l) => ({
      language_id: l.language_id,
      name: f.name,
      description: descriptionHtml,
      tag: f.tag,
      meta_title: f.meta_title,
      meta_description: f.meta_description,
      meta_keyword: f.meta_keyword,
    })),
    seo_keyword: f.seo_keyword,
    category_ids: f.category_ids,
    store_ids: [0],
    manufacturer_id: f.manufacturer_id ?? 0,
    tax_class_id: f.tax_class_id ?? 0,
    stock_status_id: f.stock_status_id ?? 0,
    price: f.price,
    quantity: f.quantity,
    image_subfolder: profile.imageSubfolder,
    images: images.map((img, i) => ({ filename: imageFiles[i], data_base64: img.buf.toString("base64") })),
    dry_run: opts.dryRun,
  };
  return { preview, payload };
}

/**
 * The supplier page was loaded but nothing gives this product a price: no catalogue price, no price typed
 * by hand, none in the draft and none on the supplier page. A failed supplier login does not count
 * (the price is unknown then, not missing).
 */
export function lacksPrice(itemId: number): boolean {
  const item = getItem(itemId);
  if (!item) return false;
  const supplier = getSupplier(getScan(item.scanId)?.supplierId ?? "");
  if (!supplier) return false;
  const work = getWork(itemId);
  if (!work.supplierUrl || work.supplierPrice?.loginError) return false;
  if ((parsePrice(item.priceRaw) ?? 0) > 0 || (item.priceOverride ?? 0) > 0) return false;
  if (typeof work.fields.price === "number" && work.fields.price > 0) return false;
  const hint = supplierPriceHint(work.supplierPrice, supplier.profile, getCachedReference()?.data ?? null);
  return !(hint && hint.gross > 0);
}

/** Price check of one item's current draft, without building the payload (used by the queue). */
export function itemPriceCheck(itemId: number): PriceCheck | null {
  const item = getItem(itemId);
  if (!item) return null;
  const supplier = getSupplier(getScan(item.scanId)?.supplierId ?? "");
  if (!supplier) return null;
  const work = getWork(itemId);
  const ref = getCachedReference()?.data ?? null;
  const price = typeof work.fields.price === "number" ? work.fields.price : null;
  // Not worked on yet → nothing to judge (sending still refuses a missing price).
  if (price == null) return null;
  const vat = vatPercent(ref, work.fields.tax_class_id ?? null);
  return checkPrice({
    final: Math.round(price * (1 + vat / 100) * 100) / 100,
    catalogueRaw: item.priceRaw,
    supplierPrice: work.supplierPrice,
    rule: supplier.profile.pricing,
    override: item.priceOverride,
  });
}
