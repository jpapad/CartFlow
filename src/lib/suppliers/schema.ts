import { z } from "zod";
import { DEFAULT_PRICING, pricingSchema } from "@/lib/pricing";

/**
 * Supplier profile ("provider adapter" configuration).
 * Shared between server (validation on save) and client (editor).
 *
 * Important invariant (enforced in Phase 4 create-product):
 * OpenCart model/sku are ALWAYS the FULL catalogue code; the searchTransform result
 * is used ONLY to query the supplier's own e-shop.
 */

const regexString = z
  .string()
  .max(300)
  .refine((s) => {
    try {
      new RegExp(s);
      return true;
    } catch {
      return false;
    }
  }, "Μη έγκυρη regular expression");

export const transformStepSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("trim") }),
  z.object({ type: z.literal("uppercase") }),
  z.object({ type: z.literal("lowercase") }),
  z.object({ type: z.literal("removeChars"), chars: z.string().min(1).max(50) }),
  z.object({ type: z.literal("takeFirst"), n: z.number().int().min(1).max(64) }),
  z.object({ type: z.literal("takeLast"), n: z.number().int().min(1).max(64) }),
  z.object({ type: z.literal("stripSuffix"), pattern: regexString.pipe(z.string().min(1)) }),
  z.object({ type: z.literal("stripPrefix"), pattern: regexString.pipe(z.string().min(1)) }),
  z.object({ type: z.literal("splitTake"), separator: z.string().min(1).max(10), index: z.number().int().min(-10).max(10) }),
  z.object({
    type: z.literal("regexReplace"),
    pattern: regexString.pipe(z.string().min(1)),
    replacement: z.string().max(100),
    flags: z.string().regex(/^[gimsu]*$/, "Επιτρεπτά flags: g i m s u").max(5),
  }),
  z.object({
    type: z.literal("regexExtract"),
    pattern: regexString.pipe(z.string().min(1)),
    group: z.number().int().min(0).max(9),
  }),
]);

export type TransformStep = z.infer<typeof transformStepSchema>;
export type TransformStepType = TransformStep["type"];

/** image/<imageSubfolder> — must stay inside catalog/imports/ */
export const imageSubfolderSchema = z
  .string()
  .trim()
  .regex(/^catalog\/imports\/[a-z0-9][a-z0-9_\-/]*$/, "Πρέπει να ξεκινά με catalog/imports/ και να έχει μόνο a-z 0-9 - _ /")
  .refine((s) => !s.includes("..") && !s.includes("//") && !s.endsWith("/"), "Μη έγκυρη διαδρομή");

export const supplierProfileSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{1,39}$/, "Slug: 2–40 χαρακτήρες, a-z 0-9 και -"),
  name: z.string().trim().min(1, "Απαιτείται όνομα").max(100),
  manufacturerId: z.number().int().positive().nullable(),
  /**
   * fixed = always manufacturerId; title = from the catalogue title (known shop manufacturer, else the
   * last word as a NEW one to create on request), falling back to manufacturerId when nothing is found.
   */
  manufacturerSource: z.enum(["fixed", "title"]).default("fixed"),
  /** catalogue word → existing shop manufacturer (e.g. «TW» → TAIWAN), used with manufacturerSource "title" */
  manufacturerAliases: z
    .array(z.object({ word: z.string().trim().min(1).max(40), manufacturerId: z.number().int().positive() }))
    .max(200)
    .default([]),
  imageSubfolder: imageSubfolderSchema,
  defaultCategoryId: z.number().int().positive().nullable(),
  defaultTaxClassId: z.number().int().positive().nullable(),
  defaultStockStatusId: z.number().int().positive().nullable(),
  /** Phase 3: supplier search URL; {query} is replaced with the transformed code. */
  searchUrlTemplate: z
    .string()
    .trim()
    .max(500)
    .refine((s) => s === "" || (/^https?:\/\//.test(s) && s.includes("{query}")), "Πρέπει να είναι http(s) URL με {query}"),
  /** Phase 2: regex that detects product codes in PDF text. */
  codePattern: z.union([z.literal(""), regexString]),
  searchTransform: z.array(transformStepSchema).max(20),
  sampleCodes: z.array(z.string().trim().min(1).max(64)).max(30),
  /** false = rule is a placeholder / not confirmed against the real supplier site. */
  transformVerified: z.boolean(),
  notes: z.string().max(2000),
  /**
   * Phase 3: optional CSS selectors for the supplier site. Empty = automatic detection
   * (JSON-LD / Open Graph / common e-shop markup). Defaults keep older stored profiles valid.
   */
  scrape: z
    .object({
      resultLink: z.string().trim().max(200).default(""),
      productTitle: z.string().trim().max(200).default(""),
      productDescription: z.string().trim().max(200).default(""),
      productImages: z.string().trim().max(200).default(""),
      productPrice: z.string().trim().max(200).default(""),
    })
    .default({ resultLink: "", productTitle: "", productDescription: "", productImages: "", productPrice: "" }),
  /** Phase 4: word appended to every product title (Tobaki: "TOBAKI"). */
  titleSuffix: z.string().trim().max(40).default(""),
  /** stock quantity new products start with (0 shows them as out of stock) */
  defaultQuantity: z.number().int().min(0).max(100000).default(10),
  /**
   * How the PDF is read: "table" = price-list rows (code | model | prices), "pattern" = regex over the text.
   * pricePick: which price of a row the pricing rule uses (last column = usually retail, first = wholesale).
   */
  detectMode: z.enum(["table", "pattern"]).default("table"),
  pricePick: z.enum(["last", "first"]).default("last"),
  /**
   * The shop stores codes with the numeric prefix of the supplier invoice ("501-TTG02" for "TTG02").
   * Then the check also finds prefixed codes, and new products get a full code (prefix suggested).
   */
  ocCodePrefix: z.boolean().default(false),
  /** How the catalogue price becomes the shop price (type, markup, VAT, rounding). */
  pricing: pricingSchema.default(DEFAULT_PRICING),
});

export type SupplierProfile = z.infer<typeof supplierProfileSchema>;

export const STEP_LABELS: Record<TransformStepType, string> = {
  trim: "Αφαίρεση κενών (trim)",
  uppercase: "Κεφαλαία",
  lowercase: "Πεζά",
  removeChars: "Αφαίρεση χαρακτήρων",
  takeFirst: "Κράτα τους πρώτους N",
  takeLast: "Κράτα τους τελευταίους N",
  stripSuffix: "Αφαίρεση κατάληξης (regex)",
  stripPrefix: "Αφαίρεση προθέματος (regex)",
  splitTake: "Διαχωρισμός & επιλογή τμήματος",
  regexReplace: "Αντικατάσταση (regex)",
  regexExtract: "Εξαγωγή ομάδας (regex)",
};

export function defaultStep(type: TransformStepType): TransformStep {
  switch (type) {
    case "trim":
    case "uppercase":
    case "lowercase":
      return { type };
    case "removeChars":
      return { type, chars: "-. " };
    case "takeFirst":
    case "takeLast":
      return { type, n: 6 };
    case "stripSuffix":
      return { type, pattern: "[-_./ ][^-_./ ]+" };
    case "stripPrefix":
      return { type, pattern: "^[A-Z]+-" };
    case "splitTake":
      return { type, separator: "-", index: 0 };
    case "regexReplace":
      return { type, pattern: "\\s+", replacement: "", flags: "g" };
    case "regexExtract":
      return { type, pattern: "^([A-Z0-9]+)", group: 1 };
  }
}

export function emptyProfile(): SupplierProfile {
  return {
    id: "",
    name: "",
    manufacturerId: null,
    manufacturerSource: "fixed",
    manufacturerAliases: [],
    imageSubfolder: "catalog/imports/",
    defaultCategoryId: null,
    defaultTaxClassId: null,
    defaultStockStatusId: null,
    searchUrlTemplate: "",
    codePattern: "",
    searchTransform: [{ type: "trim" }],
    sampleCodes: [],
    transformVerified: false,
    notes: "",
    scrape: { resultLink: "", productTitle: "", productDescription: "", productImages: "", productPrice: "" },
    titleSuffix: "",
    defaultQuantity: 10,
    detectMode: "table",
    pricePick: "last",
    ocCodePrefix: false,
    pricing: { ...DEFAULT_PRICING },
  };
}
