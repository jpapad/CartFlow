"use server";

import { z } from "zod";
import { getDb } from "@/lib/db";

export type SearchHit =
  | { kind: "item"; id: number; code: string; title: string; supplier: string; status: string }
  | { kind: "scan"; id: string; title: string; supplier: string };

/** ⌘K search: catalogue lines by code/title and catalogues by file name. Local DB only. */
export async function searchAction(raw: string): Promise<SearchHit[]> {
  const q = z.string().trim().max(80).parse(raw);
  if (q.length < 2) return [];
  const db = getDb();
  const like = `%${q.replace(/[%_\\]/g, (c) => "\\" + c)}%`;
  const norm = q.toUpperCase().replace(/[^A-Z0-9Α-Ω]/g, "");
  const items = db
    .prepare(
      `SELECT i.id, i.code, i.title, i.oc_status, s.supplier_id
       FROM scan_items i JOIN scans s ON s.id = i.scan_id
       WHERE i.code LIKE ? ESCAPE '\\' OR i.oc_code LIKE ? ESCAPE '\\' OR i.title LIKE ? ESCAPE '\\' ${norm ? "OR i.code_norm LIKE ?" : ""}
       ORDER BY (i.code = ?) DESC, (i.code LIKE ? ESCAPE '\\') DESC, i.id DESC
       LIMIT 8`,
    )
    .all(...[like, like, like, ...(norm ? [`%${norm}%`] : []), q, `${q.replace(/[%_\\]/g, (c) => "\\" + c)}%`]) as {
    id: number;
    code: string;
    title: string;
    oc_status: string;
    supplier_id: string;
  }[];
  const scans = db
    .prepare(`SELECT id, file_name, supplier_id FROM scans WHERE file_name LIKE ? ESCAPE '\\' OR supplier_id LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 4`)
    .all(like, like) as { id: string; file_name: string; supplier_id: string }[];
  const label: Record<string, string> = { new: "νέο", exists: "υπάρχει", possible_duplicate: "αβέβαιο", unchecked: "μη ελεγμένο" };
  return [
    ...items.map((r) => ({ kind: "item" as const, id: r.id, code: r.code, title: r.title, supplier: r.supplier_id, status: label[r.oc_status] ?? r.oc_status })),
    ...scans.map((s) => ({ kind: "scan" as const, id: s.id, title: s.file_name, supplier: s.supplier_id })),
  ];
}
