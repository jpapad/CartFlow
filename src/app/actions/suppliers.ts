"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { supplierProfileSchema } from "@/lib/suppliers/schema";
import { deleteSupplier, saveSupplier } from "@/lib/suppliers/repository";
import type { ActionResult } from "./opencart";

export async function saveSupplierAction(
  input: unknown,
  mode: "create" | "update",
): Promise<ActionResult<{ id: string }> & { fieldErrors?: Record<string, string> }> {
  if (mode !== "create" && mode !== "update") return { ok: false, error: "Μη έγκυρη ενέργεια." };
  const parsed = supplierProfileSchema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.join(".");
      if (!fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return { ok: false, error: "Υπάρχουν σφάλματα στη φόρμα.", fieldErrors };
  }
  try {
    saveSupplier(parsed.data, mode);
    refresh();
    return { ok: true, data: { id: parsed.data.id } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function deleteSupplierAction(id: unknown): Promise<ActionResult<null>> {
  const parsed = z.string().regex(/^[a-z0-9-]{2,40}$/).safeParse(id);
  if (!parsed.success) return { ok: false, error: "Μη έγκυρο id." };
  deleteSupplier(parsed.data);
  refresh();
  return { ok: true, data: null };
}
