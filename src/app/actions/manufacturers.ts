"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import {
  findBrandSites,
  logoCandidatesFromSite,
  readCandidate,
  storeCandidate,
  toLogoPng,
  type BrandSite,
  type LogoCandidate,
} from "@/lib/manufacturers/logo";
import { BridgeError, setManufacturerImage } from "@/lib/opencart/client";
import { getCachedReference, refreshReference } from "@/lib/opencart/reference-cache";
import type { ActionResult } from "./opencart";

async function guard<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (!(e instanceof Error) || e instanceof BridgeError) console.error("[cartflow]", e);
    return { ok: false, error: e instanceof Error ? e.message : "Απρόσμενο σφάλμα." };
  }
}

const nameSchema = z.string().trim().min(1).max(64);

/**
 * Logo candidates for a brand. With siteUrl: only that site (no AI). Without: Claude finds the
 * official site(s) first, then the first one is scanned; the others are returned to try next.
 */
export async function findLogosAction(input: { name: string; context?: string; siteUrl?: string }) {
  return guard(async (): Promise<{ sites: BrandSite[]; site: string | null; candidates: LogoCandidate[] }> => {
    const name = nameSchema.parse(input.name);
    let sites: BrandSite[] = [];
    let siteUrl = input.siteUrl?.trim() || "";
    if (siteUrl && !/^https?:\/\//i.test(siteUrl)) siteUrl = `https://${siteUrl}`;
    if (!siteUrl) {
      sites = await findBrandSites(name, z.string().max(500).parse(input.context ?? ""));
      if (!sites.length) return { sites, site: null, candidates: [] };
      siteUrl = sites[0].url;
    }
    const url = z.string().url().max(500).parse(siteUrl);
    const r = await logoCandidatesFromSite(url);
    return { sites, site: r.finalUrl, candidates: r.candidates };
  });
}

/** A logo file chosen by the user (any common image format, max 5 MB). */
export async function uploadLogoAction(form: FormData) {
  return guard(async () => {
    const f = form.get("file");
    if (!(f instanceof File)) throw new Error("Δεν δόθηκε αρχείο.");
    if (f.size > 5 * 1024 * 1024) throw new Error("Το αρχείο ξεπερνά τα 5 MB.");
    const logo = await toLogoPng(Buffer.from(await f.arrayBuffer()));
    if (!logo) throw new Error("Το αρχείο δεν είναι εικόνα που μπορεί να γίνει λογότυπο (ή είναι πολύ μικρή).");
    return storeCandidate(logo.png, logo.width, logo.height, f.name, "δικό σου αρχείο");
  });
}

/**
 * Sets / replaces the logo of an EXISTING manufacturer (approved exception, confirmed in the UI).
 * Conditional on the logo still being what the app last saw; the old file stays on the server for undo.
 */
export async function setManufacturerLogoAction(manufacturerId: number, logoId: string) {
  return guard(async () => {
    const mid = z.number().int().positive().parse(manufacturerId);
    const m = getCachedReference()?.data.manufacturers.find((x) => x.manufacturer_id === mid);
    if (!m) throw new Error("Ο κατασκευαστής δεν βρέθηκε (κάνε «Ανανέωση δεδομένων αναφοράς»).");
    if (m.image === undefined) throw new Error("Η γέφυρα στο e-shop είναι παλιά — ανέβασε το νέο zip (v2.4) για λογότυπα.");
    const png = await readCandidate(logoId);
    const db = getDb();
    const now = new Date().toISOString();
    try {
      const r = await setManufacturerImage({ manufacturerId: mid, name: m.name, expectedImage: m.image, logoPng: png });
      db.prepare(
        `INSERT INTO manufacturer_logo_changes (manufacturer_id, name, old_image, new_image, source, status, created_at)
         VALUES (?, ?, ?, ?, 'cartflow', 'applied', ?)`,
      ).run(mid, m.name, r.old_image, r.new_image ?? null, now);
    } catch (e) {
      db.prepare(
        `INSERT INTO manufacturer_logo_changes (manufacturer_id, name, old_image, new_image, source, status, error, created_at)
         VALUES (?, ?, ?, NULL, 'cartflow', 'failed', ?, ?)`,
      ).run(mid, m.name, m.image, (e as Error).message, now);
      if (e instanceof BridgeError && e.code === "image_changed")
        throw new Error("Το λογότυπο άλλαξε στο μεταξύ στο e-shop — δεν άλλαξε τίποτα. Κάνε «Ανανέωση δεδομένων αναφοράς» και ξαναδοκίμασε.");
      if (e instanceof BridgeError && e.code === "unknown_action") throw new Error("Η γέφυρα στο e-shop είναι παλιά — ανέβασε το νέο zip (v2.4).");
      throw e;
    } finally {
      await refreshReference().catch(() => {});
      refresh();
    }
    return { manufacturerId: mid };
  });
}

/** Puts back the previous logo — only if the logo is still the one this change set. */
export async function undoLogoChangeAction(changeId: number) {
  return guard(async () => {
    const id = z.number().int().positive().parse(changeId);
    const db = getDb();
    const c = db.prepare("SELECT * FROM manufacturer_logo_changes WHERE id = ?").get(id) as
      | { manufacturer_id: number; name: string; old_image: string; new_image: string | null; status: string }
      | undefined;
    if (!c || c.status !== "applied" || !c.new_image) throw new Error("Αυτή η αλλαγή δεν μπορεί να αναιρεθεί.");
    try {
      await setManufacturerImage({ manufacturerId: c.manufacturer_id, name: c.name, expectedImage: c.new_image, restoreImage: c.old_image });
    } catch (e) {
      if (e instanceof BridgeError && e.code === "image_changed")
        throw new Error("Το λογότυπο άλλαξε ξανά μετά από αυτή την αλλαγή — η αναίρεση δεν έγινε για να μη χαθεί η νεότερη αλλαγή.");
      throw e;
    } finally {
      await refreshReference().catch(() => {});
      refresh();
    }
    db.prepare("UPDATE manufacturer_logo_changes SET status = 'undone', undone_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    return { manufacturerId: c.manufacturer_id };
  });
}
