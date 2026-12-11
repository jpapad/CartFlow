import "server-only";
import { z } from "zod";
import { getBridgeConfig } from "@/lib/env";
import {
  bridgeEnvelopeSchema,
  checkSkusSchema,
  createManufacturerSchema,
  createProductSchema,
  pingSchema,
  setManufacturerImageSchema,
  referenceSchema,
  updatePriceSchema,
  type CheckSkusResult,
  type CreateManufacturerResult,
  type CreateProductPayload,
  type CreateProductResult,
  type PingResult,
  type ReferenceData,
  type SetManufacturerImageResult,
  type UpdatePriceResult, setStatusSchema, type SetStatusResult, setQuantitySchema, type SetQuantityResult, setPriceTaxSchema, type SetPriceTaxResult } from "./types";

/**
 * Server-only client for the OpenCart bridge.
 * The token is attached here and never leaves the Node.js process.
 * Read actions + the INSERT-only create-product action + the price-only update-price action.
 */

export class BridgeError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status?: number,
    /** for already_exists: the existing product ids */
    public readonly productIds?: number[],
    /** create-manufacturer already_exists: the existing manufacturer_id */
    public readonly manufacturerId?: number,
  ) {
    super(message);
    this.name = "BridgeError";
  }
}

export type BridgeMeta = { version: string; mode: string } | undefined;

async function call<S extends z.ZodType>(
  action: string,
  schema: S,
  init?: { method?: "GET" | "POST"; body?: unknown; timeoutMs?: number; query?: Record<string, string> },
): Promise<{ data: z.infer<S>; bridge: BridgeMeta }> {
  let cfg;
  try {
    cfg = getBridgeConfig();
  } catch (e) {
    throw new BridgeError("not_configured", (e as Error).message);
  }

  const url = new URL(cfg.url);
  url.searchParams.set("action", action);
  for (const [k, v] of Object.entries(init?.query ?? {})) url.searchParams.set(k, v);

  let res: Response;
  try {
    res = await fetch(url, {
      method: init?.method ?? "GET",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        // Fallback for hosts whose CGI/FastCGI setup strips the Authorization header.
        "X-CartFlow-Token": cfg.token,
        // OpenCart writes a session row for every catalog request. A fixed session id makes it
        // reuse ONE row instead of creating a new oc_session row per bridge call.
        Cookie: "OCSESSID=cartflowbridge0000000000000",
        Accept: "application/json",
        ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      cache: "no-store",
      // Never follow redirects: avoids silently downgrading to http or sending the token elsewhere.
      redirect: "error",
      signal: AbortSignal.timeout(init?.timeoutMs ?? cfg.timeoutMs),
    });
  } catch (e) {
    const err = e as Error;
    if (err.name === "TimeoutError") throw new BridgeError("timeout", `Λήξη χρόνου (${cfg.timeoutMs}ms).`);
    throw new BridgeError(
      "network",
      `Αποτυχία σύνδεσης με ${url.host} (${err.message}). Αν το URL κάνει redirect (π.χ. http→https ή www), βάλε το τελικό URL.`,
    );
  }

  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new BridgeError(
      "bad_response",
      `Η γέφυρα δεν επέστρεψε JSON (HTTP ${res.status}). Αρχή απάντησης: ${text.slice(0, 160).replace(/\s+/g, " ")}`,
      res.status,
    );
  }

  const env = bridgeEnvelopeSchema.safeParse(json);
  if (!env.success) throw new BridgeError("bad_response", `Μη αναμενόμενη μορφή απάντησης (HTTP ${res.status}).`, res.status);
  if (!env.data.ok) {
    const code = env.data.error?.code ?? "bridge_error";
    let msg = env.data.error?.message ?? "Άγνωστο σφάλμα γέφυρας.";
    if (code === "unauthorized") msg += " Το token στο .env.local πρέπει να ανήκει στο ΤΕΛΕΥΤΑΙΟ zip που ανέβηκε (κάθε npm run bridge:package φτιάχνει νέο token).";
    throw new BridgeError(code, msg, res.status, env.data.product_ids, env.data.manufacturer_id);
  }

  const parsed = schema.safeParse(env.data.data);
  if (!parsed.success) {
    throw new BridgeError(
      "schema_mismatch",
      `Η απάντηση του '${action}' δεν ταιριάζει με το αναμενόμενο σχήμα: ${parsed.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}`,
    );
  }
  return { data: parsed.data, bridge: env.data.bridge };
}

export async function ping(): Promise<{ data: PingResult; bridge: BridgeMeta }> {
  return call("ping", pingSchema);
}

export async function fetchReference(): Promise<ReferenceData> {
  return (await call("reference", referenceSchema)).data;
}

const productCodesSchema = z.object({
  products: z.array(z.object({ product_id: z.number().int(), model: z.string(), sku: z.string().nullable().transform((s) => s ?? ""), status: z.number().int() })),
  next_after: z.number().int().nullable(),
});
export type ShopCode = z.infer<typeof productCodesSchema>["products"][number];

/** Every product's model/sku/status, page by page (bridge ≥ 2.5, read-only). */
export async function fetchAllProductCodes(): Promise<ShopCode[]> {
  const out: ShopCode[] = [];
  let after = 0;
  for (let page = 0; page < 200; page++) {
    const { data } = await call("product-codes", productCodesSchema, { query: { after: String(after), limit: "5000" }, timeoutMs: 60_000 });
    out.push(...data.products);
    if (data.next_after == null) return out;
    after = data.next_after;
  }
  throw new BridgeError("bad_response", "Πάρα πολλές σελίδες κωδικών.");
}

export const CHECK_SKUS_BATCH = 400;

/** Checks codes against oc_product.model and oc_product.sku (batched). */
export async function checkSkus(codes: string[], languageId?: number, opts: { prefixMatch?: boolean } = {}): Promise<CheckSkusResult> {
  const unique = [...new Set(codes.map((c) => c.trim()).filter(Boolean))];
  const out: CheckSkusResult = { results: [], loose_matches: [], prefix_hints: {} };
  for (let i = 0; i < unique.length; i += CHECK_SKUS_BATCH) {
    const batch = unique.slice(i, i + CHECK_SKUS_BATCH);
    const { data } = await call("check-skus", checkSkusSchema, {
      method: "POST",
      body: { codes: batch, ...(languageId ? { language_id: languageId } : {}), ...(opts.prefixMatch ? { prefix_match: true } : {}) },
    });
    out.language_id = data.language_id;
    out.results.push(...data.results);
    out.loose_matches.push(...data.loose_matches);
    for (const [f, h] of Object.entries(data.prefix_hints)) out.prefix_hints[f] ??= h;
  }
  return out;
}

/**
 * Creates ONE new product (status always 0 on the bridge side). dry_run=true validates and
 * rolls back. Never retried automatically: a network error leaves the outcome unknown and the
 * caller must re-check the code before trying again.
 */
export async function createProduct(payload: CreateProductPayload): Promise<CreateProductResult> {
  return (await call("create-product", createProductSchema, { method: "POST", body: payload, timeoutMs: 90_000 })).data;
}

/**
 * Creates ONE new manufacturer (INSERT-only). The bridge refuses with "already_exists"
 * (+ manufacturerId) when one with the same name exists — ignoring case, accents and
 * Greek/Latin look-alike letters. Never modifies an existing manufacturer.
 */
export async function createManufacturer(name: string, opts: { logoPng?: Buffer; dryRun?: boolean } = {}): Promise<CreateManufacturerResult> {
  const body = {
    name,
    store_ids: [0],
    dry_run: !!opts.dryRun,
    ...(opts.logoPng ? { image: { data_base64: opts.logoPng.toString("base64") } } : {}),
  };
  return (await call("create-manufacturer", createManufacturerSchema, { method: "POST", body, timeoutMs: 30_000 })).data;
}

/**
 * The single change allowed on an EXISTING manufacturer (user-approved): its logo.
 * Refuses ("image_changed") unless the current image is still `expectedImage`; the old file stays on the server.
 * Either a new PNG (`logoPng`) or, for undo, the previous value (`restoreImage`).
 */
export async function setManufacturerImage(input: {
  manufacturerId: number;
  name: string;
  expectedImage: string;
  logoPng?: Buffer;
  restoreImage?: string;
  dryRun?: boolean;
}): Promise<SetManufacturerImageResult> {
  const body = {
    manufacturer_id: input.manufacturerId,
    name: input.name,
    expected_image: input.expectedImage,
    dry_run: !!input.dryRun,
    ...(input.logoPng ? { image: { data_base64: input.logoPng.toString("base64") } } : { restore_image: input.restoreImage ?? "" }),
  };
  return (await call("set-manufacturer-image", setManufacturerImageSchema, { method: "POST", body, timeoutMs: 30_000 })).data;
}

/**
 * Changes ONLY the price (net, without VAT) of one existing product — the single, user-confirmed
 * exception to "never modify existing products". The bridge refuses if the current price is no
 * longer `expectedPrice` (code "price_changed") or the model does not match.
 */
/** Enables/disables ONE product (status column only, conditional on `from`). Bridge ≥ 2.6 with --allow-activate. */
export async function setProductStatus(input: { productId: number; model: string; from: 0 | 1; to: 0 | 1; dryRun?: boolean }): Promise<SetStatusResult> {
  const body = { product_id: input.productId, model: input.model, from: input.from, to: input.to, dry_run: !!input.dryRun };
  return (await call("set-status", setStatusSchema, { method: "POST", body, timeoutMs: 30_000 })).data;
}

/** Sets the quantity of ONE product (quantity column only, conditional on `from`). Bridge ≥ 2.7 with --allow-stock. */
export async function setProductQuantity(input: { productId: number; model: string; from: number; to: number; dryRun?: boolean }): Promise<SetQuantityResult> {
  const body = { product_id: input.productId, model: input.model, from: input.from, to: input.to, dry_run: !!input.dryRun };
  return (await call("set-quantity", setQuantitySchema, { method: "POST", body, timeoutMs: 30_000 })).data;
}

/** Price + tax class of ONE product, conditional on both (bridge ≥ 2.8 with --allow-price-update). */
export async function setProductPriceTax(input: {
  productId: number;
  model: string;
  fromPrice: number;
  fromTaxClassId: number;
  toPrice: number;
  toTaxClassId: number;
  dryRun?: boolean;
}): Promise<SetPriceTaxResult> {
  const body = {
    product_id: input.productId,
    model: input.model,
    from_price: input.fromPrice,
    from_tax_class_id: input.fromTaxClassId,
    to_price: input.toPrice,
    to_tax_class_id: input.toTaxClassId,
    dry_run: !!input.dryRun,
  };
  return (await call("set-price-tax", setPriceTaxSchema, { method: "POST", body, timeoutMs: 30_000 })).data;
}

export async function updatePrice(input: {
  productId: number;
  model: string;
  expectedPrice: number;
  newPrice: number;
  dryRun?: boolean;
}): Promise<UpdatePriceResult> {
  const body = {
    product_id: input.productId,
    model: input.model,
    expected_price: input.expectedPrice,
    new_price: input.newPrice,
    dry_run: !!input.dryRun,
  };
  return (await call("update-price", updatePriceSchema, { method: "POST", body, timeoutMs: 30_000 })).data;
}
