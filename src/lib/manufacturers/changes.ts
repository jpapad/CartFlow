import "server-only";
import { getDb } from "@/lib/db";

/** Local log of manufacturer logo changes (for the history list and undo). */
export type LogoChange = {
  id: number;
  manufacturerId: number;
  name: string;
  oldImage: string;
  newImage: string | null;
  status: string;
  error: string | null;
  createdAt: string;
  undoneAt: string | null;
};

export function listLogoChanges(): LogoChange[] {
  return (
    getDb()
      .prepare(
        `SELECT id, manufacturer_id, name, old_image, new_image, status, error, created_at, undone_at
         FROM manufacturer_logo_changes ORDER BY id DESC LIMIT 200`,
      )
      .all() as Record<string, unknown>[]
  ).map((r) => ({
    id: r.id as number,
    manufacturerId: r.manufacturer_id as number,
    name: r.name as string,
    oldImage: r.old_image as string,
    newImage: (r.new_image as string | null) ?? null,
    status: r.status as string,
    error: (r.error as string | null) ?? null,
    createdAt: r.created_at as string,
    undoneAt: (r.undone_at as string | null) ?? null,
  }));
}

