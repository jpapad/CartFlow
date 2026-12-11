import { z } from "zod";

/** Response schemas of the PHP bridge (opencart-bridge/cartflow-bridge/index.php). */

export const languageSchema = z.object({
  language_id: z.number(),
  name: z.string(),
  code: z.string(),
  locale: z.string().nullable().optional(),
  status: z.number(),
  sort_order: z.number(),
});

export const categorySchema = z.object({
  category_id: z.number(),
  language_id: z.number(),
  name: z.string(),
  path: z.string(),
  path_ids: z.array(z.number()),
  parent_id: z.number().nullable(),
  status: z.number().nullable(),
  sort_order: z.number().nullable(),
  top: z.number().nullable().optional(),
  store_ids: z.array(z.number()),
});

export const manufacturerSchema = z.object({
  manufacturer_id: z.number(),
  name: z.string(),
  /** logo path relative to image/ ("" = none); bridge ≥ 2.4 */
  image: z.string().optional(),
  sort_order: z.number().nullable().optional(),
});

export const taxClassSchema = z.object({
  tax_class_id: z.number(),
  title: z.string(),
  description: z.string().nullable().optional(),
  rates: z.array(
    z.object({
      tax_rate_id: z.number(),
      name: z.string(),
      rate: z.number(),
      type: z.string(),
      based: z.string(),
      priority: z.number(),
    }),
  ),
});

export const stockStatusSchema = z.object({
  stock_status_id: z.number(),
  language_id: z.number(),
  name: z.string(),
});

export const storeSchema = z.object({
  store_id: z.number(),
  name: z.string(),
  url: z.string().nullable(),
});

export const pingSchema = z.object({
  php: z.string(),
  mysql: z.string(),
  db_prefix: z.string(),
  read_only_session: z.boolean(),
  product_count: z.number(),
  server_time: z.string(),
  opencart_version: z.string().nullable().optional(),
  allow_create: z.boolean().optional(),
  allow_price_update: z.boolean().optional(),
  allow_activate: z.boolean().optional(),
  allow_stock: z.boolean().optional(),
  image_dir_writable: z.boolean().nullable().optional(),
});

export const referenceSchema = z.object({
  languages: z.array(languageSchema),
  default_language_id: z.number().nullable(),
  default_language_code: z.string().nullable(),
  categories: z.array(categorySchema),
  manufacturers: z.array(manufacturerSchema),
  tax_classes: z.array(taxClassSchema),
  stock_statuses: z.array(stockStatusSchema),
  stores: z.array(storeSchema),
});

const productMatchSchema = z.object({
  product_id: z.number(),
  model: z.string(),
  sku: z.string(),
  status: z.number(),
  name: z.string().nullable(),
  /** bridge ≥ 2.1: net price, tax class and active special (default customer group) */
  price: z.number().optional(),
  tax_class_id: z.number().optional(),
  special: z.object({ price: z.number(), date_end: z.string().nullable() }).nullable().optional(),
});

export const checkSkusSchema = z.object({
  language_id: z.number().optional(),
  results: z.array(
    z.object({
      code: z.string(),
      exists: z.boolean(),
      matches: z.array(productMatchSchema.extend({ matched_on: z.enum(["model", "sku", "model+sku", "prefix"]) })),
    }),
  ),
  loose_matches: z.array(productMatchSchema).optional().default([]),
  /** bridge ≥ 2.2 with prefix_match: prefixes each code family uses in the shop, most common first */
  prefix_hints: z.record(z.string(), z.array(z.object({ prefix: z.string(), count: z.number() }))).optional().default({}),
});

export const setStatusSchema = z.object({
  dry_run: z.boolean(),
  product_id: z.number(),
  from: z.number(),
  to: z.number(),
});
export type SetStatusResult = z.infer<typeof setStatusSchema>;
export const setQuantitySchema = setStatusSchema;
export type SetQuantityResult = SetStatusResult;

export const setPriceTaxSchema = z.object({
  dry_run: z.boolean(),
  product_id: z.number(),
  from_price: z.number(),
  to_price: z.number(),
  from_tax_class_id: z.number(),
  to_tax_class_id: z.number(),
});
export type SetPriceTaxResult = z.infer<typeof setPriceTaxSchema>;

export const updatePriceSchema = z.object({
  dry_run: z.boolean(),
  product_id: z.number(),
  old_price: z.number(),
  new_price: z.number(),
});

export const createManufacturerSchema = z.object({
  dry_run: z.boolean(),
  manufacturer_id: z.number().optional(),
  name: z.string().optional(),
  would_create: z.unknown().optional(),
});
export type CreateManufacturerResult = z.infer<typeof createManufacturerSchema>;

export const setManufacturerImageSchema = z.object({
  dry_run: z.boolean(),
  manufacturer_id: z.number(),
  old_image: z.string(),
  new_image: z.string().optional(),
});
export type SetManufacturerImageResult = z.infer<typeof setManufacturerImageSchema>;

export const createProductSchema = z.object({
  dry_run: z.boolean(),
  product_id: z.number().optional(),
  model: z.string().optional(),
  status: z.literal(0).optional(),
  images: z.array(z.string()).optional(),
  seo_keywords: z.array(z.object({ store_id: z.number(), language_id: z.number(), keyword: z.string() })).optional(),
  would_create: z
    .object({
      status: z.literal(0),
      tables_engine: z.string().nullable().optional(),
      images: z.array(z.string()),
      seo_keywords: z.array(z.object({ store_id: z.number(), language_id: z.number(), keyword: z.string() })),
    })
    .optional(),
});

export type CreateProductPayload = {
  model: string;
  sku: string;
  /** supplier catalogue code without the invoice prefix — the bridge refuses if it exists under ANY prefix */
  catalog_code?: string;
  descriptions: {
    language_id: number;
    name: string;
    description: string;
    tag: string;
    meta_title: string;
    meta_description: string;
    meta_keyword: string;
  }[];
  seo_keyword: string;
  category_ids: number[];
  store_ids: number[];
  manufacturer_id: number;
  tax_class_id: number;
  stock_status_id: number;
  price: number;
  quantity: number;
  image_subfolder: string;
  images: { filename: string; data_base64: string }[];
  dry_run: boolean;
};

export const bridgeEnvelopeSchema = z.object({
  ok: z.boolean(),
  data: z.unknown().optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
  product_ids: z.array(z.number()).optional(),
  /** create-manufacturer already_exists: the existing manufacturer */
  manufacturer_id: z.number().optional(),
  /** set-manufacturer-image image_changed: what the logo is now */
  current_image: z.string().optional(),
  bridge: z.object({ version: z.string(), mode: z.string() }).optional(),
});

export type Language = z.infer<typeof languageSchema>;
export type Category = z.infer<typeof categorySchema>;
export type Manufacturer = z.infer<typeof manufacturerSchema>;
export type TaxClass = z.infer<typeof taxClassSchema>;
export type StockStatus = z.infer<typeof stockStatusSchema>;
export type Store = z.infer<typeof storeSchema>;
export type PingResult = z.infer<typeof pingSchema>;
export type ReferenceData = z.infer<typeof referenceSchema>;
export type CheckSkusResult = z.infer<typeof checkSkusSchema>;

export type UpdatePriceResult = z.infer<typeof updatePriceSchema>;
export type CreateProductResult = z.infer<typeof createProductSchema>;
export type CachedReference = { data: ReferenceData; fetchedAt: string };
