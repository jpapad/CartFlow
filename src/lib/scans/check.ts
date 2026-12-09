import "server-only";
import { checkSkus } from "@/lib/opencart/client";
import { getSupplier } from "@/lib/suppliers/repository";
import { applyOcResults, getScan, listItems } from "./repository";
import type { OcMatch, OcStatus } from "./types";

/** Case/accent-insensitive key, mirroring MySQL utf8_general_ci closely enough for attribution. */
function looseKey(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("el-GR").trimEnd();
}

/**
 * Checks every item of a scan against OpenCart (model + sku) and stores the result.
 * - exists             → exact (case-insensitive) match on model or sku → locked
 * - possible_duplicate → matched only loosely (accents etc.) → locked, needs a human look
 * - new                → no match → may be selected for the queue
 */
export async function checkScanAgainstOpenCart(scanId: string) {
  const items = listItems(scanId);
  if (items.length === 0) return { checked: 0, exists: 0, possibleDuplicate: 0, new: 0 };

  const scan = getScan(scanId);
  const prefixMatch = !!(scan && getSupplier(scan.supplierId)?.profile.ocCodePrefix);
  const res = await checkSkus(items.map((i) => i.code), undefined, { prefixMatch });
  const byCode = new Map(res.results.map((r) => [r.code.trim().toLocaleLowerCase("el-GR"), r]));
  const loose = res.loose_matches;

  const out = new Map<string, { status: OcStatus; matches: OcMatch[]; hint?: string | null }>();
  // suggested full code for a NEW line: the prefix its code family ("TTG") mostly uses in the shop
  const hintFor = (code: string) => {
    if (!prefixMatch) return null;
    const fam = code.match(/^([A-Za-z]+)\d/)?.[1]?.toUpperCase();
    const top = fam ? res.prefix_hints[fam]?.[0] : undefined;
    return top ? `${top.prefix}-${code}` : null;
  };
  let exists = 0,
    possibleDuplicate = 0,
    fresh = 0;
  for (const it of items) {
    const r = byCode.get(it.code.trim().toLocaleLowerCase("el-GR"));
    if (r?.exists) {
      // an exact match keeps its own model as the shop code (e.g. 501-TTG02)
      out.set(it.codeNorm, { status: "exists", matches: r.matches, hint: r.matches.length === 1 ? r.matches[0].model : null });
      exists++;
      continue;
    }
    const key = looseKey(it.code);
    const lm = loose.filter((m) => looseKey(m.model) === key || looseKey(m.sku) === key);
    if (lm.length) {
      out.set(it.codeNorm, { status: "possible_duplicate", matches: lm });
      possibleDuplicate++;
    } else {
      out.set(it.codeNorm, { status: "new", matches: [], hint: hintFor(it.code) });
      fresh++;
    }
  }
  applyOcResults(scanId, out);
  return { checked: items.length, exists, possibleDuplicate, new: fresh };
}
