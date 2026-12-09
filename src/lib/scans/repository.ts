import "server-only";
import { randomUUID } from "node:crypto";
import { getDb } from "@/lib/db";
import type { DetectedItem } from "@/lib/pdf/detect";
import type { PageText, Segment } from "@/lib/pdf/types";
import type { Decision, OcMatch, OcStatus, Scan, ScanItem, ScanSummary } from "./types";

type ScanRow = {
  id: string;
  supplier_id: string;
  file_name: string;
  file_sha256: string;
  file_size: number;
  page_count: number;
  code_pattern: string;
  last_checked_at: string | null;
  created_at: string;
  updated_at: string;
};

type ItemRow = {
  id: number;
  scan_id: string;
  code: string;
  code_norm: string;
  pages_json: string;
  title_detected: string;
  title: string;
  price_raw: string | null;
  context: string;
  source: "pdf" | "manual";
  oc_status: OcStatus;
  oc_matches_json: string;
  selected: number;
  decision: Decision;
  price_override: number | null;
  oc_code: string | null;
  oc_code_hint: string | null;
};

const now = () => new Date().toISOString();

function toScan(r: ScanRow): Scan {
  return {
    id: r.id,
    supplierId: r.supplier_id,
    fileName: r.file_name,
    fileSha256: r.file_sha256,
    fileSize: r.file_size,
    pageCount: r.page_count,
    codePattern: r.code_pattern,
    lastCheckedAt: r.last_checked_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function toItem(r: ItemRow, others: ScanItem["otherScans"] = []): ScanItem {
  return {
    id: r.id,
    scanId: r.scan_id,
    code: r.code,
    codeNorm: r.code_norm,
    pages: JSON.parse(r.pages_json) as number[],
    titleDetected: r.title_detected,
    title: r.title,
    priceRaw: r.price_raw,
    context: r.context,
    source: r.source,
    ocStatus: r.oc_status,
    ocMatches: JSON.parse(r.oc_matches_json) as OcMatch[],
    selected: r.selected === 1,
    decision: r.decision ?? "none",
    priceOverride: r.price_override ?? null,
    ocCode: r.oc_code ?? null,
    ocCodeHint: r.oc_code_hint ?? null,
    otherScans: others,
  };
}

function touch(scanId: string) {
  getDb().prepare("UPDATE scans SET updated_at = ? WHERE id = ?").run(now(), scanId);
}

// ------------------------------------------------------------------ scans

export function createScan(input: {
  supplierId: string;
  fileName: string;
  fileSha256: string;
  fileSize: number;
  pageCount: number;
  codePattern: string;
}): string {
  const id = randomUUID();
  const t = now();
  getDb()
    .prepare(
      `INSERT INTO scans (id, supplier_id, file_name, file_sha256, file_size, page_count, code_pattern, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, input.supplierId, input.fileName, input.fileSha256, input.fileSize, input.pageCount, input.codePattern, t, t);
  return id;
}

export function getScan(id: string): Scan | null {
  const r = getDb().prepare("SELECT * FROM scans WHERE id = ?").get(id) as ScanRow | undefined;
  return r ? toScan(r) : null;
}

export function listScans(): ScanSummary[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT s.*, COALESCE(sup.name, s.supplier_id) AS supplier_name,
              (SELECT COUNT(*) FROM scan_pages p WHERE p.scan_id = s.id) AS extracted_pages
       FROM scans s LEFT JOIN suppliers sup ON sup.id = s.supplier_id
       ORDER BY s.updated_at DESC`,
    )
    .all() as (ScanRow & { supplier_name: string; extracted_pages: number })[];
  const countStmt = db.prepare(
    `SELECT COUNT(*) total,
            SUM(oc_status='new') new, SUM(oc_status='exists') ex, SUM(oc_status='possible_duplicate') pd,
            SUM(oc_status='unchecked') un, SUM(selected) sel
     FROM scan_items WHERE scan_id = ?`,
  );
  return rows.map((r) => {
    const c = countStmt.get(r.id) as Record<string, number | null>;
    return {
      ...toScan(r),
      supplierName: r.supplier_name,
      extractedPages: r.extracted_pages,
      counts: {
        total: c.total ?? 0,
        new: c.new ?? 0,
        exists: c.ex ?? 0,
        possibleDuplicate: c.pd ?? 0,
        unchecked: c.un ?? 0,
        selected: c.sel ?? 0,
      },
    };
  });
}

export function setScanPattern(scanId: string, pattern: string) {
  getDb().prepare("UPDATE scans SET code_pattern = ?, updated_at = ? WHERE id = ?").run(pattern, now(), scanId);
}

/** Returns true if no other scan uses the same PDF file (so the file can be removed). */
export function deleteScan(scanId: string): { fileSha256: string; fileUnused: boolean } | null {
  const db = getDb();
  const scan = getScan(scanId);
  if (!scan) return null;
  const busy = db
    .prepare("SELECT 1 FROM item_work w JOIN scan_items i ON i.id = w.item_id WHERE i.scan_id = ? AND w.send_status = 'sending'")
    .get(scanId);
  if (busy) throw new Error("Υπάρχει αποστολή σε εξέλιξη σε αυτή τη σάρωση — περίμενε να ολοκληρωθεί.");
  db.prepare("DELETE FROM scans WHERE id = ?").run(scanId);
  const other = db.prepare("SELECT 1 FROM scans WHERE file_sha256 = ?").get(scan.fileSha256);
  return { fileSha256: scan.fileSha256, fileUnused: !other };
}

// ------------------------------------------------------------------ pages

export function getExtractedPageNumbers(scanId: string): number[] {
  return (getDb().prepare("SELECT page FROM scan_pages WHERE scan_id = ? ORDER BY page").all(scanId) as { page: number }[]).map(
    (r) => r.page,
  );
}

export function savePages(scanId: string, pages: PageText[]) {
  const db = getDb();
  const stmt = db.prepare(
    `INSERT INTO scan_pages (scan_id, page, segments_json, extracted_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(scan_id, page) DO UPDATE SET segments_json = excluded.segments_json, extracted_at = excluded.extracted_at`,
  );
  const t = now();
  db.exec("BEGIN");
  try {
    for (const p of pages) stmt.run(scanId, p.page, JSON.stringify(p.segments), t);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  touch(scanId);
}

export function getPages(scanId: string, from?: number, to?: number): PageText[] {
  const rows = getDb()
    .prepare(
      "SELECT page, segments_json FROM scan_pages WHERE scan_id = ? AND page >= ? AND page <= ? ORDER BY page",
    )
    .all(scanId, from ?? 1, to ?? 1_000_000) as { page: number; segments_json: string }[];
  return rows.map((r) => ({ page: r.page, segments: JSON.parse(r.segments_json) as Segment[] }));
}

// ------------------------------------------------------------------ items

export function listItems(scanId: string): ScanItem[] {
  const db = getDb();
  const rows = db.prepare("SELECT * FROM scan_items WHERE scan_id = ? ORDER BY id").all(scanId) as ItemRow[];
  const others = db
    .prepare(
      `SELECT i.code_norm, i.scan_id, i.selected, s.file_name FROM scan_items i JOIN scans s ON s.id = i.scan_id
       WHERE i.scan_id != ? AND i.code_norm IN (SELECT code_norm FROM scan_items WHERE scan_id = ?)`,
    )
    .all(scanId, scanId) as { code_norm: string; scan_id: string; selected: number; file_name: string }[];
  const map = new Map<string, ScanItem["otherScans"]>();
  for (const o of others) {
    const list = map.get(o.code_norm) ?? [];
    list.push({ scanId: o.scan_id, fileName: o.file_name, selected: o.selected === 1 });
    map.set(o.code_norm, list);
  }
  return rows.map((r) => toItem(r, map.get(r.code_norm)));
}

export function getItem(id: number): ScanItem | null {
  const r = getDb().prepare("SELECT * FROM scan_items WHERE id = ?").get(id) as ItemRow | undefined;
  return r ? toItem(r) : null;
}

/**
 * Merges a detection run into the scan.
 * - New codes are inserted.
 * - Existing codes get updated pages/context/price; the title is updated ONLY if the user never edited it.
 * - PDF items that are no longer detected are removed ONLY if untouched (not selected, title not edited).
 */
export function mergeDetected(scanId: string, detected: DetectedItem[]): { added: number; updated: number; removed: number } {
  const db = getDb();
  const existing = new Map(
    (db.prepare("SELECT * FROM scan_items WHERE scan_id = ?").all(scanId) as ItemRow[]).map((r) => [r.code_norm, r]),
  );
  const ins = db.prepare(
    `INSERT INTO scan_items (scan_id, code, code_norm, pages_json, title_detected, title, price_raw, context, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pdf', ?, ?)`,
  );
  const upd = db.prepare(
    `UPDATE scan_items SET pages_json = ?, title_detected = ?, title = ?, price_raw = ?, context = ?, updated_at = ? WHERE id = ?`,
  );
  const del = db.prepare("DELETE FROM scan_items WHERE id = ?");
  const t = now();
  let added = 0,
    updated = 0,
    removed = 0;
  const seen = new Set<string>();

  db.exec("BEGIN");
  try {
    for (const d of detected) {
      seen.add(d.codeNorm);
      const ex = existing.get(d.codeNorm);
      if (!ex) {
        ins.run(scanId, d.code, d.codeNorm, JSON.stringify(d.pages), d.titleDetected, d.titleDetected, d.priceRaw, d.context, t, t);
        added++;
      } else {
        const userEdited = ex.title !== ex.title_detected;
        const pages = [...new Set([...(JSON.parse(ex.pages_json) as number[]), ...d.pages])].sort((a, b) => a - b);
        upd.run(JSON.stringify(pages), d.titleDetected, userEdited ? ex.title : d.titleDetected, d.priceRaw, d.context, t, ex.id);
        updated++;
      }
    }
    const worked = new Set(
      (
        db
          .prepare(
            `SELECT i.id FROM scan_items i WHERE i.scan_id = ? AND (EXISTS (SELECT 1 FROM item_work w WHERE w.item_id = i.id)
               OR EXISTS (SELECT 1 FROM item_images m WHERE m.item_id = i.id)
               OR EXISTS (SELECT 1 FROM price_changes c WHERE c.item_id = i.id)
               OR i.decision != 'none' OR i.price_override IS NOT NULL)`,
          )
          .all(scanId) as { id: number }[]
      ).map((r) => r.id),
    );
    for (const [norm, ex] of existing) {
      if (seen.has(norm) || ex.source !== "pdf" || worked.has(ex.id)) continue;
      if (ex.selected === 0 && ex.title === ex.title_detected) {
        del.run(ex.id);
        removed++;
      }
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  touch(scanId);
  return { added, updated, removed };
}

export function addManualItem(scanId: string, code: string, codeNorm: string, title: string): number {
  const t = now();
  const r = getDb()
    .prepare(
      `INSERT INTO scan_items (scan_id, code, code_norm, title_detected, title, source, created_at, updated_at)
       VALUES (?, ?, ?, '', ?, 'manual', ?, ?)`,
    )
    .run(scanId, code, codeNorm, title, t, t);
  touch(scanId);
  return Number(r.lastInsertRowid);
}

export function updateItemTitle(id: number, title: string) {
  getDb().prepare("UPDATE scan_items SET title = ?, updated_at = ? WHERE id = ?").run(title, now(), id);
}

/** Selection is only allowed for items verified as NEW in OpenCart (enforced here, not just in the UI). */
export function setItemsSelected(scanId: string, ids: number[] | "all-new" | "none", selected: boolean): number {
  const db = getDb();
  const t = now();
  let changes = 0;
  if (ids === "none") {
    changes = Number(db.prepare("UPDATE scan_items SET selected = 0, updated_at = ? WHERE scan_id = ?").run(t, scanId).changes);
  } else if (ids === "all-new") {
    changes = Number(
      db
        .prepare("UPDATE scan_items SET selected = ?, updated_at = ? WHERE scan_id = ? AND oc_status = 'new'")
        .run(selected ? 1 : 0, t, scanId).changes,
    );
  } else {
    const stmt = db.prepare(
      // 'unchecked' too: lines of a catalogue read without a shop connection; sendItem checks them first
      `UPDATE scan_items SET selected = ?, updated_at = ? WHERE id = ? AND scan_id = ? AND (? = 0 OR oc_status IN ('new','unchecked'))`,
    );
    for (const id of ids) changes += Number(stmt.run(selected ? 1 : 0, t, id, scanId, selected ? 1 : 0).changes);
  }
  touch(scanId);
  return changes;
}

export function deleteItem(scanId: string, id: number) {
  const busy = getDb().prepare("SELECT send_status FROM item_work WHERE item_id = ? AND send_status IN ('sending','sent')").get(id);
  if (busy) throw new Error("Το προϊόν έχει σταλεί (ή στέλνεται) στο OpenCart — δεν διαγράφεται από το ιστορικό.");
  getDb().prepare("DELETE FROM scan_items WHERE id = ? AND scan_id = ?").run(id, scanId);
  touch(scanId);
}

/** Stores OpenCart check results. Items that turn out to exist are force-deselected (locked). */
export function applyOcResults(
  scanId: string,
  results: Map<string, { status: OcStatus; matches: OcMatch[]; hint?: string | null }>,
) {
  const db = getDb();
  const t = now();
  const stmt = db.prepare(
    `UPDATE scan_items SET oc_status = ?, oc_matches_json = ?, oc_code_hint = COALESCE(?, oc_code_hint),
            selected = CASE WHEN ? = 'new' THEN selected ELSE 0 END, updated_at = ?
     WHERE scan_id = ? AND code_norm = ?`,
  );
  db.exec("BEGIN");
  try {
    for (const [norm, r] of results) stmt.run(r.status, JSON.stringify(r.matches), r.hint ?? null, r.status, t, scanId, norm);
    db.prepare("UPDATE scans SET last_checked_at = ?, updated_at = ? WHERE id = ?").run(t, t, scanId);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export function setDecision(scanId: string, ids: number[], decision: Decision): number {
  const db = getDb();
  const stmt = db.prepare(
    // "ignore"/"later" also take the item out of the queue (unless it is already being sent)
    `UPDATE scan_items SET decision = ?, selected = CASE WHEN ? = 'none' THEN selected ELSE 0 END, updated_at = ?
     WHERE id = ? AND scan_id = ? AND NOT EXISTS (SELECT 1 FROM item_work w WHERE w.item_id = scan_items.id AND w.send_status IN ('sending','sent'))`,
  );
  const t = now();
  let n = 0;
  for (const id of ids) n += Number(stmt.run(decision, decision, t, id, scanId).changes);
  touch(scanId);
  return n;
}

/** Full shop code ("501-TTG02"). Must be the catalogue code itself or "<digits>-" + it. */
export function isValidOcCode(code: string, ocCode: string): boolean {
  const esc = code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return ocCode === code || new RegExp(`^\\d{1,4}-${esc}$`).test(ocCode);
}

export function setOcCode(scanId: string, id: number, ocCode: string | null) {
  const busy = getDb().prepare("SELECT 1 FROM item_work WHERE item_id = ? AND send_status IN ('sending','sent')").get(id);
  if (busy) throw new Error("Το προϊόν έχει σταλεί — ο κωδικός δεν αλλάζει.");
  getDb().prepare("UPDATE scan_items SET oc_code = ?, updated_at = ? WHERE id = ? AND scan_id = ?").run(ocCode, now(), id, scanId);
  touch(scanId);
}

export function setPriceOverride(scanId: string, id: number, gross: number | null) {
  getDb().prepare("UPDATE scan_items SET price_override = ?, updated_at = ? WHERE id = ? AND scan_id = ?").run(gross, now(), id, scanId);
  touch(scanId);
}
