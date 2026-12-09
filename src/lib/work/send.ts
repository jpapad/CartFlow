import "server-only";
import { BridgeError, checkSkus, createProduct } from "@/lib/opencart/client";
import { applyOcResults, getItem } from "@/lib/scans/repository";
import type { OcMatch } from "@/lib/scans/types";
import { rememberCreated } from "@/lib/opencart/shop-codes";
import { buildPayload } from "./compose";
import { beginSend, finishSend, getWork } from "./repository";

export type SendOutcome =
  | { ok: true; dryRun: boolean; productId?: number; details: unknown }
  | { ok: false; error: string; locked?: boolean };

/**
 * Sends ONE item to OpenCart:
 *   1. builds + validates the payload locally
 *   2. re-checks the code against OpenCart right now (never trust an old check)
 *   3. marks the item 'sending' atomically (prevents double-clicks / parallel sends)
 *   4. create-product (bridge re-checks model/sku inside a transaction, status=0)
 * Network failures are NOT retried: the outcome is unknown, and the next attempt starts again at step 2.
 */
export async function sendItem(itemId: number, dryRun: boolean): Promise<SendOutcome> {
  const item = getItem(itemId);
  if (!item) return { ok: false, error: "Το προϊόν δεν βρέθηκε." };
  const work = getWork(itemId);
  if (work.sendStatus === "sent") return { ok: false, error: `Έχει ήδη σταλεί (product_id ${work.ocProductId}).`, locked: true };
  if (work.sendStatus === "sending") return { ok: false, error: "Αποστολή ήδη σε εξέλιξη." };

  const { preview, payload } = await buildPayload(itemId, { withImages: true, dryRun });
  if (!payload) return { ok: false, error: preview.problems.join(" · ") || "Μη έγκυρα στοιχεία." };

  // 2) fresh existence check
  let check;
  try {
    // prefix suppliers (Tobaki): the catalogue code under any invoice prefix + the full shop code;
    // everyone else: exactly the code from the file
    check = payload.catalog_code
      ? await checkSkus([...new Set([item.code, payload.model])], undefined, { prefixMatch: true })
      : await checkSkus([payload.model]);
  } catch (e) {
    return { ok: false, error: `Ο έλεγχος ύπαρξης απέτυχε — δεν στάλθηκε τίποτα. ${e instanceof BridgeError ? e.message : ""}` };
  }
  const r = check.results.find((x) => x.exists) ?? check.results[0];
  const loose = check.loose_matches;
  if (r?.exists || loose.length > 0) {
    const matches: OcMatch[] = r?.exists ? r.matches : loose;
    applyOcResults(item.scanId, new Map([[item.codeNorm, { status: r?.exists ? "exists" : "possible_duplicate", matches }]]));
    const ids = matches.map((m) => m.product_id).join(", ");
    if (!dryRun && work.sendStatus === "error") {
      finishSend(itemId, { ok: false, error: `Ο κωδικός υπάρχει πλέον στο OpenCart (product_id ${ids}) — πιθανώς από προηγούμενη αποστολή. Έλεγξέ το στο admin.` });
    }
    return { ok: false, error: `Ο κωδικός ${item.ocCode ?? item.code} υπάρχει ήδη στο OpenCart (product_id ${ids}). Δεν στάλθηκε τίποτα.`, locked: true };
  }

  // a line queued without a shop connection is now confirmed new
  if (item.ocStatus === "unchecked") applyOcResults(item.scanId, new Map([[item.codeNorm, { status: "new", matches: [] }]]));

  if (dryRun) {
    try {
      const res = await createProduct(payload);
      return { ok: true, dryRun: true, details: res.would_create ?? res };
    } catch (e) {
      return { ok: false, error: e instanceof BridgeError ? `[${e.code}] ${e.message}` : (e as Error).message };
    }
  }

  // 3) atomic state change
  if (!beginSend(itemId)) return { ok: false, error: "Αποστολή ήδη σε εξέλιξη ή ήδη ολοκληρωμένη." };

  // 4) create
  try {
    const res = await createProduct(payload);
    if (!res.product_id) throw new BridgeError("bad_response", "Η γέφυρα δεν επέστρεψε product_id.");
    finishSend(itemId, { ok: true, productId: res.product_id, response: res });
    rememberCreated(res.product_id, payload.model, payload.sku || payload.model);
    return { ok: true, dryRun: false, productId: res.product_id, details: res };
  } catch (e) {
    let msg: string;
    if (e instanceof BridgeError) {
      if (e.code === "already_exists") {
        applyOcResults(item.scanId, new Map([[item.codeNorm, { status: "exists", matches: (e.productIds ?? []).map((id) => ({ product_id: id, model: item.code, sku: item.code, status: 0, name: null })) }]]));
        msg = `Ο κωδικός υπάρχει ήδη στο OpenCart (product_id ${e.productIds?.join(", ") ?? "?"}). Δεν δημιουργήθηκε τίποτα.`;
      } else if (e.code === "timeout" || e.code === "network") {
        msg = `Άγνωστη έκβαση (${e.message}). Πριν ξαναστείλεις, η εφαρμογή θα ελέγξει αυτόματα αν δημιουργήθηκε.`;
      } else {
        msg = `[${e.code}] ${e.message}`;
      }
    } else {
      msg = (e as Error).message;
    }
    finishSend(itemId, { ok: false, error: msg });
    return { ok: false, error: msg };
  }
}
