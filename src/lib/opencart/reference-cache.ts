import "server-only";
import { getDb } from "@/lib/db";
import { fetchReference } from "./client";
import { referenceSchema, type CachedReference, type ReferenceData } from "./types";

/**
 * Local cache of OpenCart reference data (categories, manufacturers, tax classes, ...).
 * Used by supplier profiles now, and by AI category suggestion in Phase 4
 * (suggestions are restricted to category_ids present in this cache).
 */

export function getCachedReference(): CachedReference | null {
  const row = getDb().prepare("SELECT data_json, fetched_at FROM oc_reference_cache WHERE id = 1").get() as
    | { data_json: string; fetched_at: string }
    | undefined;
  if (!row) return null;
  const parsed = referenceSchema.safeParse(JSON.parse(row.data_json));
  if (!parsed.success) return null;
  return { data: normalize(parsed.data), fetchedAt: row.fetched_at };
}

/** Shop data may contain leading/trailing or non-breaking spaces in names; trim for display and sort naturally. */
function normalize(data: ReferenceData): ReferenceData {
  const clean = (s: string) => s.replace(/[\s ]+/g, " ").trim();
  const byName = (a: string, b: string) => a.localeCompare(b, "el", { sensitivity: "base", numeric: true });
  return {
    ...data,
    manufacturers: data.manufacturers.map((m) => ({ ...m, name: clean(m.name) })).sort((a, b) => byName(a.name, b.name)),
    categories: data.categories
      .map((c) => ({ ...c, name: clean(c.name), path: c.path.split(" > ").map(clean).join(" > ") }))
      .sort((a, b) => a.language_id - b.language_id || byName(a.path, b.path)),
    tax_classes: data.tax_classes.map((t) => ({ ...t, title: clean(t.title) })),
    stock_statuses: data.stock_statuses.map((s) => ({ ...s, name: clean(s.name) })),
  };
}

export async function refreshReference(): Promise<CachedReference> {
  const data = await fetchReference();
  const fetchedAt = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO oc_reference_cache (id, data_json, fetched_at) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json, fetched_at = excluded.fetched_at`,
    )
    .run(JSON.stringify(data), fetchedAt);
  return { data, fetchedAt };
}
