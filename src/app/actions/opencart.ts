"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { BridgeError, checkSkus, ping } from "@/lib/opencart/client";
import { refreshReference } from "@/lib/opencart/reference-cache";
import { syncShopCodes } from "@/lib/opencart/shop-codes";
import type { CheckSkusResult, PingResult } from "@/lib/opencart/types";

export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string; code?: string };

function toError(e: unknown): { ok: false; error: string; code?: string } {
  if (e instanceof BridgeError) return { ok: false, error: e.message, code: e.code };
  console.error("[cartflow] unexpected error", e);
  return { ok: false, error: "Απρόσμενο σφάλμα (δες το terminal του Next.js)." };
}

export async function testConnectionAction(): Promise<
  ActionResult<PingResult & { bridgeVersion?: string; bridgeMode?: string }>
> {
  try {
    const { data, bridge } = await ping();
    return { ok: true, data: { ...data, bridgeVersion: bridge?.version, bridgeMode: bridge?.mode } };
  } catch (e) {
    return toError(e);
  }
}

export async function refreshReferenceAction(): Promise<
  ActionResult<{ fetchedAt: string; counts: Record<string, number>; codesNote?: string }>
> {
  try {
    const { data, fetchedAt } = await refreshReference();
    // local list of product codes (offline hints); an older bridge simply doesn't have it yet
    let codes: number | null = null;
    let codesNote: string | undefined;
    try {
      codes = (await syncShopCodes()).count;
    } catch (e) {
      codesNote =
        e instanceof BridgeError && e.code === "unknown_action"
          ? "Η λίστα κωδικών για εργασία χωρίς σύνδεση θέλει τη γέφυρα v2.5 — ανέβασε το νέο zip."
          : `Η λίστα κωδικών δεν ανανεώθηκε: ${(e as Error).message}`;
    }
    refresh();
    return {
      ok: true,
      data: {
        fetchedAt,
        counts: {
          categories: data.categories.length,
          manufacturers: data.manufacturers.length,
          tax_classes: data.tax_classes.length,
          stock_statuses: data.stock_statuses.length,
          languages: data.languages.length,
          stores: data.stores.length,
          ...(codes != null ? { product_codes: codes } : {}),
        },
        codesNote,
      },
    };
  } catch (e) {
    return toError(e);
  }
}

const codesInput = z.array(z.string().max(64)).max(2000);

export async function checkSkusAction(codes: string[]): Promise<ActionResult<CheckSkusResult>> {
  const parsed = codesInput.safeParse(codes);
  if (!parsed.success) return { ok: false, error: "Μη έγκυρη λίστα κωδικών (max 2000, έως 64 χαρακτήρες ο καθένας)." };
  try {
    return { ok: true, data: await checkSkus(parsed.data) };
  } catch (e) {
    return toError(e);
  }
}
