"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { BridgeError } from "@/lib/opencart/client";
import { detectCodes, normalizeCode } from "@/lib/pdf/detect";
import { detectTable } from "@/lib/pdf/detect-table";
import { extractPage, openPdf } from "@/lib/pdf/extract";
import type { PageText } from "@/lib/pdf/types";
import { checkScanAgainstOpenCart } from "@/lib/scans/check";
import { pdfPath, removePdf } from "@/lib/scans/files";
import {
  addManualItem,
  deleteItem,
  deleteScan,
  getExtractedPageNumbers,
  getItem,
  getPages,
  getScan,
  mergeDetected,
  savePages,
  setDecision,
  setItemsSelected,
  isValidOcCode,
  listItems,
  setOcCode,
  setPriceOverride,
  setScanPattern,
  updateItemTitle,
} from "@/lib/scans/repository";
import { getSupplier, saveSupplier } from "@/lib/suppliers/repository";
import { getCachedReference } from "@/lib/opencart/reference-cache";
import { grossToNet } from "@/lib/pricing";
import { applyPriceChange, settleStuckChanges, undoPriceChange } from "@/lib/prices/service";
import { vatPercent } from "@/lib/work/compose";
import type { ActionResult } from "./opencart";

const scanId = z.string().uuid();
const pattern = z.string().max(300);
const MAX_PAGES_PER_CALL = 10;

function bridgeMsg(e: unknown) {
  return e instanceof BridgeError ? `[${e.code}] ${e.message}` : "Απρόσμενο σφάλμα (δες το terminal).";
}

function requireScan(id: unknown) {
  const p = scanId.safeParse(id);
  if (!p.success) throw new Error("Μη έγκυρη σάρωση.");
  const scan = getScan(p.data);
  if (!scan) throw new Error("Η σάρωση δεν βρέθηκε.");
  return scan;
}

async function guard<T>(fn: () => Promise<T> | T): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (!(e instanceof Error) || e instanceof BridgeError) console.error("[cartflow]", e);
    return { ok: false, error: e instanceof Error ? e.message : "Απρόσμενο σφάλμα." };
  }
}

// ------------------------------------------------------------------ step 1: extract text

/** Extracts up to MAX_PAGES_PER_CALL pages; the client calls this in chunks to show progress. */
export async function extractPagesAction(id: string, from: number, to: number) {
  return guard(async () => {
    const scan = requireScan(id);
    const range = z
      .object({ from: z.number().int().min(1), to: z.number().int().min(1) })
      .refine((r) => r.from <= r.to && r.to <= scan.pageCount && r.to - r.from < MAX_PAGES_PER_CALL)
      .safeParse({ from, to });
    if (!range.success) throw new Error(`Μη έγκυρο εύρος σελίδων (1–${scan.pageCount}, έως ${MAX_PAGES_PER_CALL} ανά κλήση).`);
    const doc = await openPdf(pdfPath(scan.fileSha256));
    const pages: PageText[] = [];
    for (let p = range.data.from; p <= range.data.to; p++) pages.push(await extractPage(doc, p));
    savePages(scan.id, pages);
    return { pages: pages.map((p) => ({ page: p.page, segments: p.segments.length })) };
  });
}

export async function finishExtractionAction() {
  refresh();
}

export async function getPageTextAction(id: string, page: number) {
  return guard(() => {
    const scan = requireScan(id);
    const p = getPages(scan.id, page, page)[0];
    if (!p) throw new Error(`Η σελίδα ${page} δεν έχει εξαχθεί ακόμα.`);
    return p;
  });
}

// ------------------------------------------------------------------ step 2: detect codes

export async function previewDetectionAction(id: string, pat: string) {
  return guard(() => {
    const scan = requireScan(id);
    const pp = pattern.safeParse(pat);
    if (!pp.success) throw new Error("Πολύ μεγάλη regex.");
    const pages = getPages(scan.id);
    const r = detectCodes(pages, pp.data);
    return {
      error: r.error,
      generic: r.generic,
      pagesScanned: pages.length,
      count: r.items.length,
      sample: r.items.slice(0, 40).map((i) => ({ code: i.code, pages: i.pages, title: i.titleDetected, price: i.priceRaw })),
    };
  });
}

/** Detects over ALL extracted pages, merges into the table, then checks OpenCart. */
export async function applyDetectionAction(id: string, pat: string) {
  return guard(async () => {
    const scan = requireScan(id);
    const pp = pattern.safeParse(pat);
    if (!pp.success) throw new Error("Πολύ μεγάλη regex.");
    const r = detectCodes(getPages(scan.id), pp.data);
    if (r.error) throw new Error(r.error);
    setScanPattern(scan.id, pp.data);
    const merge = mergeDetected(scan.id, r.items);
    let check: Awaited<ReturnType<typeof checkScanAgainstOpenCart>> | null = null;
    let checkError: string | null = null;
    try {
      check = await checkScanAgainstOpenCart(scan.id);
    } catch (e) {
      checkError = bridgeMsg(e);
    }
    refresh();
    return { merge, check, checkError };
  });
}

export async function recheckAction(id: string) {
  return guard(async () => {
    const scan = requireScan(id);
    try {
      const r = await checkScanAgainstOpenCart(scan.id);
      refresh();
      return r;
    } catch (e) {
      throw new Error(bridgeMsg(e));
    }
  });
}

export async function savePatternToSupplierAction(id: string, pat: string) {
  return guard(() => {
    const scan = requireScan(id);
    const sup = getSupplier(scan.supplierId);
    if (!sup) throw new Error("Ο προμηθευτής δεν υπάρχει πια.");
    const pp = pattern.safeParse(pat);
    if (!pp.success) throw new Error("Πολύ μεγάλη regex.");
    new RegExp(pp.data);
    saveSupplier({ ...sup.profile, codePattern: pp.data }, "update");
    refresh();
    return null;
  });
}

// ------------------------------------------------------------------ step 3: confirmation table

export async function updateTitleAction(itemId: number, title: string) {
  return guard(() => {
    const t = z.string().max(255).parse(title.replace(/\s+/g, " ").trim());
    if (!getItem(itemId)) throw new Error("Η εγγραφή δεν βρέθηκε.");
    updateItemTitle(itemId, t);
    return null;
  });
}

export async function selectItemsAction(id: string, ids: number[] | "all-new" | "none", selected: boolean) {
  return guard(() => {
    const scan = requireScan(id);
    let parsed = z.union([z.array(z.number().int()).max(5000), z.enum(["all-new", "none"])]).parse(ids);
    let skipped: string[] = [];
    // Shops that store codes with the invoice prefix: a line enters the queue only with its full code
    // (the suggested one is taken automatically; without any, the user must type it first).
    if (selected && parsed !== "none" && getSupplier(scan.supplierId)?.profile.ocCodePrefix) {
      const wanted = new Set(parsed === "all-new" ? [] : parsed);
      const items = listItems(scan.id).filter((i) => (i.ocStatus === "new" || (i.ocStatus === "unchecked" && parsed !== "all-new")) && (parsed === "all-new" || wanted.has(i.id)));
      const ok: number[] = [];
      for (const i of items) {
        const full = i.ocCode ?? i.ocCodeHint;
        if (!full) skipped.push(i.code);
        else {
          if (!i.ocCode) setOcCode(scan.id, i.id, full);
          ok.push(i.id);
        }
      }
      parsed = ok;
    }
    const changed = setItemsSelected(scan.id, parsed, selected);
    refresh();
    if (skipped.length && !changed) throw new Error(`Γράψε πρώτα τον πλήρη κωδικό e-shop (πρόθεμα τιμολογίου-κωδικός, π.χ. 501-TTG02) για: ${skipped.slice(0, 8).join(", ")}${skipped.length > 8 ? "…" : ""}`);
    skipped = skipped.slice(0, 50);
    return { changed, skipped };
  });
}

/** Full shop code for a line ("501-TTG02"); null/"" = back to the suggestion. */
export async function setOcCodeAction(id: string, itemId: number, value: string | null) {
  return guard(() => {
    const scan = requireScan(id);
    const item = getItem(z.number().int().parse(itemId));
    if (!item || item.scanId !== scan.id) throw new Error("Η εγγραφή δεν βρέθηκε.");
    const v = (value ?? "").trim().toUpperCase();
    if (v && !isValidOcCode(item.code.toUpperCase(), v)) throw new Error(`Ο κωδικός πρέπει να είναι ${item.code} ή πρόθεμα-${item.code} (π.χ. 501-${item.code}).`);
    if (v.length > 64) throw new Error("Μέχρι 64 χαρακτήρες.");
    setOcCode(scan.id, item.id, v ? (v === item.code.toUpperCase() ? item.code : `${v.split("-")[0]}-${item.code}`) : null);
    refresh();
    return null;
  });
}

export async function addManualItemAction(id: string, code: string, title: string) {
  return guard(async () => {
    const scan = requireScan(id);
    const c = code.trim();
    if (!c || c.length > 64) throw new Error("Ο κωδικός πρέπει να έχει 1–64 χαρακτήρες.");
    const norm = normalizeCode(c);
    try {
      addManualItem(scan.id, c, norm, title.trim().slice(0, 255));
    } catch {
      throw new Error(`Ο κωδικός ${c} υπάρχει ήδη στον πίνακα.`);
    }
    let checkError: string | null = null;
    try {
      await checkScanAgainstOpenCart(scan.id);
    } catch (e) {
      checkError = bridgeMsg(e);
    }
    refresh();
    return { checkError };
  });
}

export async function deleteItemAction(id: string, itemId: number) {
  return guard(() => {
    const scan = requireScan(id);
    deleteItem(scan.id, z.number().int().parse(itemId));
    refresh();
    return null;
  });
}

export async function deleteScanAction(id: string) {
  return guard(async () => {
    const scan = requireScan(id);
    const r = deleteScan(scan.id);
    if (r?.fileUnused) await removePdf(r.fileSha256);
    return null;
  });
}

export async function extractedPagesAction(id: string) {
  return guard(() => getExtractedPageNumbers(requireScan(id).id));
}

// ------------------------------------------------------------------ decisions & prices

const decisionSchema = z.enum(["none", "ignore", "later"]);

export async function setDecisionAction(id: string, ids: number[], decision: "none" | "ignore" | "later") {
  return guard(() => {
    const scan = requireScan(id);
    const n = setDecision(scan.id, z.array(z.number().int()).max(5000).parse(ids), decisionSchema.parse(decision));
    refresh();
    return { changed: n };
  });
}

/** Final price WITH VAT chosen by hand (null = back to the supplier rule). */
export async function setPriceOverrideAction(id: string, itemId: number, gross: number | null) {
  return guard(() => {
    const scan = requireScan(id);
    const g = z.number().positive().max(9_999_999).nullable().parse(gross);
    const item = getItem(z.number().int().parse(itemId));
    if (!item || item.scanId !== scan.id) throw new Error("Η εγγραφή δεν βρέθηκε.");
    setPriceOverride(scan.id, item.id, g == null ? null : Math.round(g * 100) / 100);
    refresh();
    return null;
  });
}

/**
 * Applies ONE confirmed price change to an existing product. The client calls this once per
 * product (after the confirmation screen) to show progress. Everything is re-validated here:
 * the line must be an exact single match and the user must have seen the current price.
 */
export async function applyPriceChangeAction(id: string, itemId: number, newGross: number, seenNet: number) {
  return guard(async () => {
    const scan = requireScan(id);
    const item = getItem(z.number().int().parse(itemId));
    if (!item || item.scanId !== scan.id) throw new Error("Η εγγραφή δεν βρέθηκε.");
    const g = z.number().positive().max(9_999_999).parse(newGross);
    const seen = z.number().nonnegative().parse(seenNet);
    if (item.ocStatus !== "exists" || item.ocMatches.length !== 1) throw new Error("Αλλαγή τιμής μόνο για κωδικό με ακριβώς ένα προϊόν στο e-shop.");
    const m = item.ocMatches[0];
    if (m.price == null) throw new Error("Άγνωστη τρέχουσα τιμή — αναβάθμισε τη γέφυρα (2.1) και κάνε επανέλεγχο.");
    if (Math.abs(m.price - seen) > 0.00005) throw new Error("Η τιμή που είδες δεν είναι η τελευταία γνωστή — κάνε επανέλεγχο.");
    const ref = getCachedReference()?.data ?? null;
    const vat = vatPercent(ref, m.tax_class_id);
    const change = await applyPriceChange({
      itemId: item.id,
      scanId: scan.id,
      productId: m.product_id,
      model: m.model,
      name: m.name,
      expectedPrice: m.price,
      newPrice: grossToNet(g, vat),
      vatPct: vat,
    });
    return change;
  });
}

export async function undoPriceChangeAction(changeId: number) {
  return guard(async () => {
    const r = await undoPriceChange(z.number().int().positive().parse(changeId));
    refresh();
    return r;
  });
}

export async function refreshAfterPricesAction() {
  refresh();
}

/** Auto-processing: detection with the scan's (or supplier's) pattern + OpenCart check. */
export async function autoDetectAction(id: string) {
  return guard(async () => {
    const scan = requireScan(id);
    const sup = getSupplier(scan.supplierId)?.profile;
    const pat = scan.codePattern || sup?.codePattern || "";
    const table = sup?.detectMode === "table";
    const r = table ? detectTable(getPages(scan.id), { pricePick: sup.pricePick }) : detectCodes(getPages(scan.id), pat);
    if (r.error) throw new Error(r.error);
    if (!table) setScanPattern(scan.id, pat);
    const merge = mergeDetected(scan.id, r.items);
    let checkError: string | null = null;
    try {
      await settleStuckChanges().catch(() => 0);
      await checkScanAgainstOpenCart(scan.id);
    } catch (e) {
      checkError = bridgeMsg(e);
    }
    refresh();
    return { merge, generic: r.generic, checkError };
  });
}
