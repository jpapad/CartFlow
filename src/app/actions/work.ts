"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { AiError, enrichProduct } from "@/lib/ai/enrich";
import { imageOptionsSchema } from "@/lib/images/pipeline-types";
import { addImage, approvedJpegs, deleteImage, getImage, MAX_IMAGE_BYTES, moveImage, reprocessImage, setApproved } from "@/lib/images/store";
import { safeFetch } from "@/lib/net/safe-fetch";
import { BridgeError, createManufacturer, setManufacturerImage } from "@/lib/opencart/client";
import { getCachedReference, refreshReference } from "@/lib/opencart/reference-cache";
import { readCandidate } from "@/lib/manufacturers/logo";
import { nameKey } from "@/lib/suppliers/manufacturer";
import { getItem, getScan, setDecision } from "@/lib/scans/repository";
import { getSupplier, saveSupplier } from "@/lib/suppliers/repository";
import { autoPick, fetchProductPage, searchSupplier } from "@/lib/suppliers/scrape";
import { supplierJar } from "@/lib/suppliers/session";
import { applyTransform } from "@/lib/suppliers/transform";
import { AI_FIELDS, applyAi, buildPayload, defaultLanguageId, initialFields, lacksPrice, supplierPriceHint, titleDropWords, titleRuleForItem, titleSuffixFor, type InsertPreview } from "@/lib/work/compose";
import {
  assertEditable,
  getWork,
  saveAi,
  saveFields,
  saveSearch,
  saveSupplierPage,
  saveSupplierText,
  setReady,
} from "@/lib/work/repository";
import { sendItem, type SendOutcome } from "@/lib/work/send";
import { activateItems, deactivateItems, undoActivation, type ActivationOutcome } from "@/lib/work/activation";
import { setQuantities, undoQuantity, type QuantityOutcome } from "@/lib/work/stock";
import { fixTax, undoTaxFix, type TaxFixOutcome } from "@/lib/work/tax-fix";
import { fixTitles, type TitleFix } from "@/lib/ai/titles";
import { baseTitle, dropTrailing, needsTitleFix, sameLetters } from "@/lib/work/title";
import type { AiResult, ProductFieldsDraft } from "@/lib/work/types";
import type { ActionResult } from "./opencart";

const itemIdSchema = z.number().int().positive();

async function guard<T>(fn: () => Promise<T> | T): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (!(e instanceof Error) || e instanceof BridgeError) console.error("[cartflow]", e);
    return { ok: false, error: e instanceof Error ? e.message : "Απρόσμενο σφάλμα." };
  }
}

function ctx(itemId: unknown) {
  const id = itemIdSchema.parse(itemId);
  const item = getItem(id);
  if (!item) throw new Error("Το προϊόν δεν βρέθηκε.");
  const scan = getScan(item.scanId);
  if (!scan) throw new Error("Η σάρωση δεν βρέθηκε.");
  const supplier = getSupplier(scan.supplierId);
  if (!supplier) throw new Error("Ο προμηθευτής δεν βρέθηκε.");
  return { id, item, scan, profile: supplier.profile };
}

/**
 * Catalogue without a price (e.g. arrivals newsletter): when the draft has no price yet, take it from
 * the supplier page through the supplier's pricing rule. Never overwrites a price that is already there.
 */
function fillPriceFromSupplier(id: number): boolean {
  const { item, profile } = ctx(id);
  const work = getWork(id);
  if (!Object.keys(work.fields).length || work.fields.price != null || item.priceRaw || item.priceOverride != null) return false;
  const hint = supplierPriceHint(work.supplierPrice, profile, getCachedReference()?.data ?? null, work.fields.tax_class_id);
  if (!hint) return false;
  saveFields(id, { ...work.fields, price: hint.net });
  return true;
}

// ------------------------------------------------------------------ step 1: supplier search

export async function searchSupplierAction(itemId: number, queryOverride?: string) {
  return guard(async () => {
    const { id, item, profile } = ctx(itemId);
    assertEditable(id);
    const q = z.string().trim().max(100).optional().parse(queryOverride);
    const query = q || applyTransform(item.code, profile.searchTransform).output || item.code;
    try {
      const r = await searchSupplier(profile, query, item.code);
      saveSearch(id, { query, url: r.searchUrl, candidates: r.candidates, error: null });
      // A shop that redirected straight to the product: load it right away.
      if (r.directProduct && r.candidates[0]) {
        const page = await fetchProductPage(profile, r.candidates[0].url);
        saveSupplierPage(id, { url: page.url, title: page.title, text: page.description, images: page.images, price: page.price });
        fillPriceFromSupplier(id);
      }
      refresh();
      return { count: r.candidates.length, direct: r.directProduct, diagnostic: r.diagnostic ?? null };
    } catch (e) {
      saveSearch(id, { query, url: "", candidates: null, error: (e as Error).message });
      refresh();
      throw e;
    }
  });
}

export type AutoSupplierOutcome = {
  itemId: number;
  /** loaded = page fetched; choose = several results, the user picks; none = no result; skip = already done / locked */
  status: "loaded" | "choose" | "none" | "skip" | "error";
  /** loaded: the code was seen on the result (false = it was the only product the search returned) */
  exact?: boolean;
  price?: string | null;
  priced?: boolean;
  /** the supplier login failed: prices are not visible, the caller should stop */
  loginError?: string | null;
  error?: string;
};

/**
 * «Φόρτωση από προμηθευτή» for many products, called one product at a time by the queue (so it can
 * show progress and be stopped). Same read-only search + page load as the manual panel; it only picks
 * a result on its own when the match is unambiguous (see autoPick), otherwise it leaves the results
 * for the user. Never touches a product that already has a supplier page or was sent.
 */
export async function autoSupplierAction(itemId: number): Promise<ActionResult<AutoSupplierOutcome>> {
  return guard(async () => {
    const { id, item, profile } = ctx(itemId);
    const work = getWork(id);
    if (work.sendStatus === "sent" || work.sendStatus === "sending" || work.supplierUrl) return { itemId: id, status: "skip" } as AutoSupplierOutcome;
    const query = applyTransform(item.code, profile.searchTransform).output || item.code;
    let r;
    try {
      r = await searchSupplier(profile, query, item.code);
    } catch (e) {
      saveSearch(id, { query, url: "", candidates: null, error: (e as Error).message });
      return { itemId: id, status: "error", error: (e as Error).message } as AutoSupplierOutcome;
    }
    saveSearch(id, { query, url: r.searchUrl, candidates: r.candidates, error: null });
    const pick = r.directProduct && r.candidates[0] ? { url: r.candidates[0].url, exact: true } : autoPick(r.candidates, item.code);
    if (!pick) return { itemId: id, status: r.candidates.length ? "choose" : "none" } as AutoSupplierOutcome;
    const page = await fetchProductPage(profile, pick.url);
    saveSupplierPage(id, { url: page.url, title: page.title, text: page.description, images: page.images, price: page.price });
    const priced = fillPriceFromSupplier(id);
    return {
      itemId: id,
      status: "loaded",
      exact: pick.exact,
      price: page.price?.raw ?? page.price?.exTax ?? null,
      priced,
      loginError: page.price?.loginError ?? null,
    } as AutoSupplierOutcome;
  });
}

/**
 * Products whose supplier page has no price leave the queue: they are set aside («Αργότερα») in their
 * catalogue, where «Επαναφορά» brings them back. Re-checked here — only products that still lack a price.
 */
export async function parkPricelessAction(itemIds: number[]): Promise<ActionResult<{ parked: { itemId: number; code: string }[] }>> {
  return guard(() => {
    const ids = z.array(itemIdSchema).max(5000).parse(itemIds);
    const byScan = new Map<string, { itemId: number; code: string }[]>();
    for (const id of ids) {
      const item = getItem(id);
      if (!item || !lacksPrice(id)) continue;
      const w = getWork(id);
      if (w.sendStatus === "sent" || w.sendStatus === "sending") continue;
      byScan.set(item.scanId, [...(byScan.get(item.scanId) ?? []), { itemId: id, code: item.code }]);
    }
    const parked: { itemId: number; code: string }[] = [];
    for (const [scanId, list] of byScan) {
      setDecision(scanId, list.map((x) => x.itemId), "later");
      parked.push(...list);
    }
    if (parked.length) refresh();
    return { parked };
  });
}

export async function pickCandidateAction(itemId: number, url: string) {
  return guard(async () => {
    const { id, profile } = ctx(itemId);
    assertEditable(id);
    const u = z.string().url().max(2000).parse(url);
    const page = await fetchProductPage(profile, u);
    saveSupplierPage(id, { url: page.url, title: page.title, text: page.description, images: page.images, price: page.price });
    const priced = fillPriceFromSupplier(id);
    refresh();
    return { images: page.images.length, hasText: !!page.description, price: page.price, priced };
  });
}

export async function saveSupplierTextAction(itemId: number, text: string) {
  return guard(() => {
    const { id } = ctx(itemId);
    saveSupplierText(id, z.string().max(20000).parse(text));
    return null;
  });
}

// ------------------------------------------------------------------ step 2: images

export async function importSupplierImageAction(itemId: number, imageUrl: string) {
  return guard(async () => {
    const { id, profile } = ctx(itemId);
    assertEditable(id);
    const u = z.string().url().max(2000).parse(imageUrl);
    const work = getWork(id);
    const res = await safeFetch(u, {
      // supplier session cookies: the jar itself only sends them to the supplier's own site
      jar: supplierJar(profile),
      maxBytes: MAX_IMAGE_BYTES,
      accept: "image/avif,image/webp,image/jpeg,image/png,image/*;q=0.8",
      referer: work.supplierUrl ?? undefined,
      timeoutMs: 20000,
    });
    const img = await addImage(id, "supplier", res.body, res.url);
    refresh();
    return img;
  });
}

export async function reprocessImageAction(imageId: number, options: unknown) {
  return guard(async () => {
    const img = getImage(itemIdSchema.parse(imageId));
    if (!img) throw new Error("Η εικόνα δεν βρέθηκε.");
    assertEditable(img.itemId);
    const out = await reprocessImage(img.id, imageOptionsSchema.parse(options));
    refresh();
    return out;
  });
}

export async function imageCommandAction(imageId: number, cmd: "approve" | "unapprove" | "up" | "down" | "delete") {
  return guard(async () => {
    const img = getImage(itemIdSchema.parse(imageId));
    if (!img) throw new Error("Η εικόνα δεν βρέθηκε.");
    assertEditable(img.itemId);
    if (cmd === "approve") setApproved(img.id, true);
    else if (cmd === "unapprove") setApproved(img.id, false);
    else if (cmd === "up") moveImage(img.id, -1);
    else if (cmd === "down") moveImage(img.id, 1);
    else if (cmd === "delete") await deleteImage(img.id);
    else throw new Error("Άγνωστη εντολή.");
    refresh();
    return null;
  });
}

// ------------------------------------------------------------------ step 3: AI + fields

export async function generateAiAction(itemId: number) {
  return guard(async (): Promise<{ ai: AiResult; model: string; fallbackUsed: boolean }> => {
    const { id, item, profile } = ctx(itemId);
    assertEditable(id);
    const cached = getCachedReference();
    if (!cached) throw new Error("Δεν υπάρχουν δεδομένα αναφοράς OpenCart (Σύνδεση OpenCart → Ανανέωση).");
    const ref = cached.data;
    const lang = defaultLanguageId(ref);
    const work = getWork(id);
    const main = (await approvedJpegs(id))[0]?.buf ?? null;
    try {
      const { result, model, fallbackUsed } = await enrichProduct({
        code: item.code,
        // without the supplier's abbreviation of the manufacturer («… TW» → TAIWAN is the suffix)
        catalogueTitle: dropTrailing(item.title, titleDropWords(profile, work.fields.manufacturer_id ?? null)),
        cataloguePrice: item.priceRaw,
        catalogueContext: item.context,
        supplierName: profile.name,
        // the AI only sees a real brand: no suffix (e.g. generic OEM) → no manufacturer name to add to the title
        manufacturerName: titleSuffixFor(item, profile, ref, work.fields.manufacturer_id ?? null) || null,
        supplierTitle: work.supplierTitle,
        supplierText: work.supplierText,
        supplierUrl: work.supplierUrl,
        titleSuffix: titleSuffixFor(item, profile, ref, work.fields.manufacturer_id ?? null),
        supplierNotes: profile.notes,
        categories: ref.categories.filter((c) => c.language_id === lang).map((c) => ({ id: c.category_id, path: c.path })),
        defaultCategoryId: profile.defaultCategoryId,
        mainImageJpeg: main,
        itemId: id,
      });
      saveAi(id, result, model);
      // Non-destructive: the AI fills fields that are empty or untouched (still the catalogue
      // default or the previous AI text). Fields the user edited stay; the new AI text for them
      // shows as a suggestion to accept or reject.
      const init = initialFields(item, profile, ref, work.supplierPrice);
      const cur = Object.keys(work.fields).length ? work.fields : init;
      const proposed = applyAi(cur, result);
      const prevAi = work.ai ? applyAi(cur, work.ai) : null;
      const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
      const empty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.length === 0);
      const merged = { ...cur };
      for (const k of AI_FIELDS) {
        if (empty(cur[k]) || same(cur[k], init[k]) || (prevAi && same(cur[k], prevAi[k]))) Object.assign(merged, { [k]: proposed[k] });
      }
      saveFields(id, merged);
      refresh();
      return { ai: result, model, fallbackUsed };
    } catch (e) {
      if (e instanceof AiError) throw new Error(e.message);
      throw e;
    }
  });
}

export async function resetFieldsAction(itemId: number) {
  return guard(() => {
    const { id, item, profile } = ctx(itemId);
    const ref = getCachedReference()?.data ?? null;
    const work = getWork(id);
    const base = initialFields(item, profile, ref, work.supplierPrice);
    saveFields(id, work.ai ? applyAi(base, work.ai) : base);
    refresh();
    return null;
  });
}

const draftSchema = z
  .object({
    name: z.string().max(255),
    description: z.string().max(65000),
    meta_title: z.string().max(255),
    meta_description: z.string().max(255),
    meta_keyword: z.string().max(255),
    tag: z.string().max(1000),
    seo_keyword: z.string().max(200),
    category_ids: z.array(z.number().int().positive()).max(10),
    manufacturer_id: z.number().int().positive().nullable(),
    tax_class_id: z.number().int().positive().nullable(),
    stock_status_id: z.number().int().positive().nullable(),
    price: z.number().min(0).max(1_000_000),
    quantity: z.number().int().min(0).max(1_000_000),
  })
  .partial();

/**
 * Creates a NEW manufacturer in the shop (INSERT-only, after the user's confirmation) and returns its id.
 * If one with the same name already exists (case / accents / Greek-Latin look-alikes ignored),
 * nothing is created and the existing id is returned.
 */
export async function createManufacturerAction(itemId: number, rawName: string, logoId?: string) {
  return guard(async () => {
    ctx(itemId);
    const name = z.string().trim().min(2, "Όνομα κατασκευαστή: τουλάχιστον 2 χαρακτήρες.").max(64).parse(rawName).replace(/\s+/g, " ");
    if (!nameKey(name)) throw new Error("Το όνομα πρέπει να έχει γράμματα ή αριθμούς.");
    // 1) local check against the cached list (fresh enough for a click; the bridge re-checks anyway)
    const local = getCachedReference()?.data.manufacturers.find((m) => nameKey(m.name) === nameKey(name));
    if (local) return { id: local.manufacturer_id, name: local.name, created: false };
    // 2) create (the bridge refuses duplicates inside its lock)
    let id: number;
    let created = true;
    let logoError: string | null = null;
    const logoPng = logoId ? await readCandidate(logoId) : undefined;
    try {
      // The logo goes in a second, separate call: a logo inside create-manufacturer was cut off by
      // bridges ≤ 2.7.0 (16 KB body limit → "Invalid JSON"); set-manufacturer-image takes up to 2 MB.
      const r = await createManufacturer(name);
      if (!r.manufacturer_id) throw new BridgeError("bad_response", "Η γέφυρα δεν επέστρεψε manufacturer_id.");
      id = r.manufacturer_id;
    } catch (e) {
      if (e instanceof BridgeError && e.code === "already_exists" && e.manufacturerId) {
        id = e.manufacturerId;
        created = false;
      } else if (e instanceof BridgeError && e.code === "unknown_action") {
        throw new Error("Η γέφυρα στο e-shop είναι παλιά έκδοση — ανέβασε το νέο zip (v2.3) για δημιουργία κατασκευαστή.");
      } else throw e;
    }
    // 3) logo of a manufacturer we just created (it has no image yet → expected "")
    if (created && logoPng) {
      try {
        await setManufacturerImage({ manufacturerId: id, name, expectedImage: "", logoPng });
      } catch (e) {
        logoError = e instanceof Error ? e.message : String(e);
      }
    }
    // 4) the new manufacturer must appear in the lists right away
    await refreshReference();
    refresh();
    return { id, name, created, logoError };
  });
}

/**
 * Remembers (locally, in the supplier profile — nothing is written to the shop) that a catalogue word
 * means an EXISTING shop manufacturer, e.g. Eleftheriou «TW» → TAIWAN. Applies to all of this supplier's items.
 */
export async function addManufacturerAliasAction(itemId: number, rawWord: string, manufacturerId: number) {
  return guard(() => {
    const { profile } = ctx(itemId);
    const word = z.string().trim().min(1).max(40).parse(rawWord);
    const mid = z.number().int().positive().parse(manufacturerId);
    const m = getCachedReference()?.data.manufacturers.find((x) => x.manufacturer_id === mid);
    if (!m) throw new Error("Ο κατασκευαστής δεν βρέθηκε στη λίστα του e-shop — πάτα «Ανανέωση λιστών».");
    const key = nameKey(word);
    if (!key) throw new Error("Η λέξη πρέπει να έχει γράμματα ή αριθμούς.");
    const aliases = [...profile.manufacturerAliases.filter((a) => nameKey(a.word) !== key), { word, manufacturerId: mid }];
    saveSupplier({ ...profile, manufacturerAliases: aliases }, "update");
    refresh();
    return { id: mid, name: m.name };
  });
}

export async function saveFieldsAction(itemId: number, fields: ProductFieldsDraft) {
  return guard(() => {
    const { id } = ctx(itemId);
    saveFields(id, draftSchema.parse(fields));
    return null;
  });
}

// ------------------------------------------------------------------ step 4: preview & send

export async function previewAction(itemId: number) {
  return guard(async (): Promise<InsertPreview> => {
    const { id } = ctx(itemId);
    return (await buildPayload(id, { withImages: false, dryRun: true })).preview;
  });
}

export async function setReadyAction(itemId: number, ready: boolean) {
  return guard(async () => {
    const { id } = ctx(itemId);
    if (ready) {
      const { preview } = await buildPayload(id, { withImages: false, dryRun: true });
      if (!preview.ok) throw new Error(preview.problems.join(" · "));
    }
    setReady(id, ready);
    refresh();
    return null;
  });
}

export async function sendAction(itemId: number, dryRun: boolean): Promise<ActionResult<SendOutcome>> {
  return guard(async () => {
    const { id } = ctx(itemId);
    const out = await sendItem(id, z.boolean().parse(dryRun));
    refresh();
    return out;
  });
}

const itemIdsSchema = z.array(z.number().int().positive()).min(1).max(500);

/** Enables products CartFlow created (status 0 → 1 only, conditional, logged for undo). */
export async function activateItemsAction(itemIds: number[]): Promise<ActionResult<ActivationOutcome[]>> {
  return guard(async () => {
    const out = await activateItems([...new Set(itemIdsSchema.parse(itemIds))]);
    refresh();
    return out;
  });
}

/** Fixes price + tax class of CartFlow products sent with a tax class by mistake (conditional, logged for undo). */
export async function fixTaxAction(itemIds: number[]): Promise<ActionResult<TaxFixOutcome[]>> {
  return guard(async () => {
    const out = await fixTax([...new Set(itemIdsSchema.parse(itemIds))]);
    refresh();
    return out;
  });
}

export async function undoTaxFixAction(fixId: number): Promise<ActionResult<TaxFixOutcome>> {
  return guard(async () => {
    const out = await undoTaxFix(z.number().int().positive().parse(fixId));
    refresh();
    return out;
  });
}

/** Disables products CartFlow created (status 1 → 0 only, conditional, logged for undo). */
export async function deactivateItemsAction(itemIds: number[]): Promise<ActionResult<ActivationOutcome[]>> {
  return guard(async () => {
    const out = await deactivateItems([...new Set(itemIdsSchema.parse(itemIds))]);
    refresh();
    return out;
  });
}

/** Reverts one activation/deactivation, only if the product still has the new status. */
export async function undoActivationAction(changeId: number): Promise<ActionResult<ActivationOutcome>> {
  return guard(async () => {
    const out = await undoActivation(z.number().int().positive().parse(changeId));
    refresh();
    return out;
  });
}

/** Titles of not-yet-sent items that break the shop convention (nothing is saved). */
function titleTargets(itemIds: number[]) {
  const out: { id: number; title: string; suffix: string; drop: string[] }[] = [];
  for (const id of itemIds) {
    const item = getItem(id);
    const work = getWork(id);
    const name = typeof work.fields.name === "string" ? work.fields.name : "";
    if (!item || !name || work.sendStatus === "sent" || work.sendStatus === "sending") continue;
    const rule = titleRuleForItem(id) ?? { suffix: "", drop: [] };
    if (needsTitleFix(name, rule.suffix)) out.push({ id, title: name, ...rule });
  }
  return out;
}

/** Proposes corrected titles (convention + Greek accents via AI). Nothing is saved. */
export async function previewTitleFixesAction(itemIds: number[]): Promise<ActionResult<TitleFix[]>> {
  return guard(async () => {
    const targets = titleTargets([...new Set(itemIdsSchema.parse(itemIds))]);
    return targets.length ? await fixTitles(targets) : [];
  });
}

/** Saves approved titles: only the title (and meta title when it was the same text), only on unsent items. */
export async function applyTitleFixesAction(fixes: { id: number; after: string }[]): Promise<ActionResult<number>> {
  return guard(() => {
    const list = z.array(z.object({ id: z.number().int().positive(), after: z.string().trim().min(3).max(255) })).max(500).parse(fixes);
    let n = 0;
    for (const f of list) {
      const t = titleTargets([f.id])[0];
      // Only case / accents / suffix format may change — never the words themselves.
      if (!t || !sameLetters(f.after, baseTitle(t.title, t.suffix, t.drop))) continue;
      const work = getWork(f.id);
      const metaWasTitle = work.fields.meta_title === work.fields.name;
      saveFields(f.id, { ...work.fields, name: f.after, ...(metaWasTitle ? { meta_title: f.after } : {}) });
      setReady(f.id, work.ready);
      n++;
    }
    refresh();
    return n;
  });
}

/** Sets the stock quantity of products CartFlow created (quantity column only, conditional, logged for undo). */
export async function setQuantitiesAction(itemIds: number[], quantity: number): Promise<ActionResult<QuantityOutcome[]>> {
  return guard(async () => {
    const out = await setQuantities([...new Set(itemIdsSchema.parse(itemIds))], z.number().int().min(0).max(100000).parse(quantity));
    refresh();
    return out;
  });
}

/** Reverts one quantity change, only if the shop still has the quantity CartFlow set. */
export async function undoQuantityAction(changeId: number): Promise<ActionResult<QuantityOutcome>> {
  return guard(async () => {
    const out = await undoQuantity(z.number().int().positive().parse(changeId));
    refresh();
    return out;
  });
}
