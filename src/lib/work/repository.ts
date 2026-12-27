import "server-only";
import { getDb } from "@/lib/db";
import { activationStates } from "./activation";
import { quantityStates } from "./stock";
import { taxFixCandidates, taxFixUndoIds } from "./tax-fix";
import type { PriceCheck } from "./price-check";
import type { AiResult, Candidate, ItemWork, ProductFieldsDraft, SendStatus, SupplierPrice } from "./types";

type WorkRow = {
  item_id: number;
  search_query: string | null;
  search_url: string | null;
  candidates_json: string | null;
  searched_at: string | null;
  search_error: string | null;
  supplier_url: string | null;
  supplier_title: string | null;
  supplier_text: string | null;
  supplier_images_json: string;
  supplier_price_json: string | null;
  ai_json: string | null;
  ai_model: string | null;
  ai_at: string | null;
  fields_json: string;
  ready: number;
  send_status: SendStatus;
  oc_product_id: number | null;
  sent_at: string | null;
  send_error: string | null;
  send_response_json: string | null;
};

const now = () => new Date().toISOString();

function toWork(r: WorkRow): ItemWork {
  return {
    itemId: r.item_id,
    searchQuery: r.search_query,
    searchUrl: r.search_url,
    candidates: r.candidates_json ? (JSON.parse(r.candidates_json) as Candidate[]) : null,
    searchedAt: r.searched_at,
    searchError: r.search_error,
    supplierUrl: r.supplier_url,
    supplierTitle: r.supplier_title,
    supplierText: r.supplier_text,
    supplierImages: JSON.parse(r.supplier_images_json) as string[],
    supplierPrice: r.supplier_price_json ? (JSON.parse(r.supplier_price_json) as SupplierPrice) : null,
    ai: r.ai_json ? (JSON.parse(r.ai_json) as AiResult) : null,
    aiModel: r.ai_model,
    aiAt: r.ai_at,
    fields: JSON.parse(r.fields_json) as ProductFieldsDraft,
    ready: r.ready === 1,
    sendStatus: r.send_status,
    ocProductId: r.oc_product_id,
    sentAt: r.sent_at,
    sendError: r.send_error,
    sendResponse: r.send_response_json ? JSON.parse(r.send_response_json) : null,
  };
}

function ensure(itemId: number) {
  getDb().prepare("INSERT OR IGNORE INTO item_work (item_id, updated_at) VALUES (?, ?)").run(itemId, now());
}

export function getWork(itemId: number): ItemWork {
  ensure(itemId);
  return toWork(getDb().prepare("SELECT * FROM item_work WHERE item_id = ?").get(itemId) as WorkRow);
}

/** Every mutation goes through here: a SENT item is locked forever (it now lives in OpenCart). */
function update(itemId: number, sets: Record<string, string | number | null>) {
  ensure(itemId);
  const cols = Object.keys(sets);
  const sql = `UPDATE item_work SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE item_id = ? AND send_status <> 'sent'`;
  const r = getDb().prepare(sql).run(...cols.map((c) => sets[c]), now(), itemId);
  if (r.changes === 0) throw new Error("Το προϊόν έχει ήδη σταλεί στο OpenCart — είναι κλειδωμένο.");
}

export function assertEditable(itemId: number) {
  const w = getWork(itemId);
  if (w.sendStatus === "sent") throw new Error("Το προϊόν έχει ήδη σταλεί στο OpenCart — είναι κλειδωμένο.");
  if (w.sendStatus === "sending") throw new Error("Αποστολή σε εξέλιξη — περίμενε.");
}

export function saveSearch(itemId: number, d: { query: string; url: string; candidates: Candidate[] | null; error: string | null }) {
  update(itemId, {
    search_query: d.query,
    search_url: d.url,
    candidates_json: d.candidates ? JSON.stringify(d.candidates) : null,
    search_error: d.error,
    searched_at: now(),
  });
}

export function saveSupplierPage(itemId: number, d: { url: string; title: string; text: string; images: string[]; price: SupplierPrice | null }) {
  update(itemId, {
    supplier_price_json: d.price ? JSON.stringify(d.price) : null,
    supplier_url: d.url,
    supplier_title: d.title,
    supplier_text: d.text,
    supplier_images_json: JSON.stringify(d.images),
  });
}

export function saveSupplierText(itemId: number, text: string) {
  update(itemId, { supplier_text: text });
}

export function saveAi(itemId: number, ai: AiResult, model: string) {
  update(itemId, { ai_json: JSON.stringify(ai), ai_model: model, ai_at: now() });
}

export function saveFields(itemId: number, fields: ProductFieldsDraft) {
  update(itemId, { fields_json: JSON.stringify(fields), ready: 0 });
}

export function setReady(itemId: number, ready: boolean) {
  update(itemId, { ready: ready ? 1 : 0 });
}

/** Atomically moves none/error → sending. Returns false if another request already started. */
export function beginSend(itemId: number): boolean {
  ensure(itemId);
  const r = getDb()
    .prepare("UPDATE item_work SET send_status = 'sending', send_error = NULL, updated_at = ? WHERE item_id = ? AND send_status IN ('none','error')")
    .run(now(), itemId);
  return r.changes === 1;
}

export function finishSend(itemId: number, d: { ok: true; productId: number; response: unknown } | { ok: false; error: string; response?: unknown }) {
  const db = getDb();
  if (d.ok) {
    db.prepare(
      "UPDATE item_work SET send_status = 'sent', oc_product_id = ?, sent_at = ?, send_error = NULL, send_response_json = ?, updated_at = ? WHERE item_id = ?",
    ).run(d.productId, now(), JSON.stringify(d.response ?? null), now(), itemId);
    // Mirror into the scan queue: this code now exists in OpenCart.
    db.prepare("UPDATE scan_items SET oc_status = 'exists', selected = 0, updated_at = ? WHERE id = ?").run(now(), itemId);
  } else {
    db.prepare(
      "UPDATE item_work SET send_status = 'error', send_error = ?, send_response_json = ?, updated_at = ? WHERE item_id = ? AND send_status = 'sending'",
    ).run(d.error, d.response === undefined ? null : JSON.stringify(d.response), now(), itemId);
  }
}

/** Recovers items stuck in 'sending' (e.g. the app was stopped mid-request). */
export function resetStuckSending(itemId: number, error: string) {
  getDb()
    .prepare("UPDATE item_work SET send_status = 'error', send_error = ?, updated_at = ? WHERE item_id = ? AND send_status = 'sending'")
    .run(error, now(), itemId);
}

export type QueueRow = {
  itemId: number;
  scanId: string;
  scanFile: string;
  supplierId: string;
  code: string;
  title: string;
  priceRaw: string | null;
  ocStatus: string;
  selected: boolean;
  imagesApproved: number;
  hasSupplierPage: boolean;
  hasAi: boolean;
  ready: boolean;
  sendStatus: SendStatus;
  ocProductId: number | null;
  sendError: string | null;
  /** sent items only: is the product enabled in the shop (as far as CartFlow knows) */
  ocActive: boolean;
  /** sent items only: id of the last activation that can be undone */
  activationUndoId: number | null;
  /** sent items only: quantity in the shop as far as CartFlow knows, and the last undoable change */
  ocQuantity: number | null;
  quantityUndoId: number | null;
  /** sent with a tax class by mistake → the corrected final price */
  taxFix: { fromPrice: number; toPrice: number; vatPct: number } | null;
  taxFixUndoId: number | null;
  /** filled by the page (not by listQueue): price sanity check of the current draft */
  priceCheck?: PriceCheck | null;
  /** product title of the draft (null = not set yet) */
  name: string | null;
  /** filled by the page: the title does not follow the shop convention */
  titleFix?: boolean;
  /** filled by the page: supplier page loaded, but no price anywhere (see lacksPrice) */
  noPrice?: boolean;
};

/** The work queue = items selected in any scan, plus anything already worked on / sent. */
export function listQueue(): QueueRow[] {
  const rows = getDb()
    .prepare(
      `SELECT i.id AS item_id, i.scan_id, s.file_name, s.supplier_id, i.code, i.title, i.price_raw, i.oc_status, i.selected,
              w.supplier_url, w.ai_json IS NOT NULL AS has_ai, COALESCE(w.ready, 0) AS ready,
              COALESCE(w.send_status, 'none') AS send_status, w.oc_product_id, w.send_error,
              json_extract(w.fields_json, '$.name') AS draft_name,
              (SELECT COUNT(*) FROM item_images im WHERE im.item_id = i.id AND im.approved = 1) AS images_approved
       FROM scan_items i
       JOIN scans s ON s.id = i.scan_id
       LEFT JOIN item_work w ON w.item_id = i.id
       WHERE i.selected = 1 OR w.send_status IN ('sending','sent','error')
       ORDER BY CASE COALESCE(w.send_status,'none') WHEN 'sent' THEN 1 ELSE 0 END, s.created_at DESC, i.code`,
    )
    .all() as Record<string, unknown>[];
  const states = activationStates();
  const qty = quantityStates();
  const tax = taxFixCandidates();
  const taxUndo = taxFixUndoIds();
  return rows.map((r) => ({
    itemId: r.item_id as number,
    scanId: r.scan_id as string,
    scanFile: r.file_name as string,
    supplierId: r.supplier_id as string,
    code: r.code as string,
    title: r.title as string,
    priceRaw: r.price_raw as string | null,
    ocStatus: r.oc_status as string,
    selected: r.selected === 1,
    imagesApproved: r.images_approved as number,
    hasSupplierPage: !!r.supplier_url,
    hasAi: r.has_ai === 1,
    ready: r.ready === 1,
    sendStatus: r.send_status as SendStatus,
    ocProductId: r.oc_product_id as number | null,
    sendError: r.send_error as string | null,
    name: (r.draft_name as string | null) || null,
    ocActive: states.get(r.item_id as number)?.active ?? false,
    activationUndoId: states.get(r.item_id as number)?.undoId ?? null,
    ocQuantity: qty.get(r.item_id as number)?.quantity ?? null,
    quantityUndoId: qty.get(r.item_id as number)?.undoId ?? null,
    taxFix: (() => {
      const c = tax.get(r.item_id as number);
      return c ? { fromPrice: c.fromPrice, toPrice: c.toPrice, vatPct: c.vatPct } : null;
    })(),
    taxFixUndoId: taxUndo.get(r.item_id as number) ?? null,
  }));
}
