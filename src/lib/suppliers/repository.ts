import "server-only";
import { getDb } from "@/lib/db";
import { supplierProfileSchema, type SupplierProfile } from "./schema";

type Row = { id: string; name: string; profile_json: string; created_at: string; updated_at: string };

export type StoredSupplier = { profile: SupplierProfile; createdAt: string; updatedAt: string; invalid?: string };

function toStored(row: Row): StoredSupplier {
  const parsed = supplierProfileSchema.safeParse(JSON.parse(row.profile_json));
  if (parsed.success) return { profile: parsed.data, createdAt: row.created_at, updatedAt: row.updated_at };
  // Keep a broken row visible instead of hiding it.
  const raw = JSON.parse(row.profile_json) as SupplierProfile;
  return {
    profile: raw,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    invalid: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
  };
}

export function listSuppliers(): StoredSupplier[] {
  const rows = getDb().prepare("SELECT * FROM suppliers ORDER BY name COLLATE NOCASE").all() as Row[];
  return rows.map(toStored);
}

export function getSupplier(id: string): StoredSupplier | null {
  const row = getDb().prepare("SELECT * FROM suppliers WHERE id = ?").get(id) as Row | undefined;
  return row ? toStored(row) : null;
}

/** mode=create fails if the id exists; mode=update fails if it doesn't. */
export function saveSupplier(profile: SupplierProfile, mode: "create" | "update"): void {
  const db = getDb();
  const now = new Date().toISOString();
  const exists = db.prepare("SELECT 1 FROM suppliers WHERE id = ?").get(profile.id);
  if (mode === "create" && exists) throw new Error(`Υπάρχει ήδη προμηθευτής με slug "${profile.id}".`);
  if (mode === "update" && !exists) throw new Error(`Δεν βρέθηκε προμηθευτής "${profile.id}".`);
  if (mode === "create") {
    db.prepare("INSERT INTO suppliers (id, name, profile_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(
      profile.id,
      profile.name,
      JSON.stringify(profile),
      now,
      now,
    );
  } else {
    db.prepare("UPDATE suppliers SET name = ?, profile_json = ?, updated_at = ? WHERE id = ?").run(
      profile.name,
      JSON.stringify(profile),
      now,
      profile.id,
    );
  }
}

export function deleteSupplier(id: string): void {
  getDb().prepare("DELETE FROM suppliers WHERE id = ?").run(id);
}
