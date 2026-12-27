import { z } from "zod";
import type { ImageOptions } from "@/lib/images/pipeline-types";

/** Shared (client + server) types for the per-item workbench (Phases 3–4). */

export type Candidate = { url: string; title: string; image: string | null; score: number };

export type ItemImage = {
  id: number;
  itemId: number;
  source: "supplier" | "paste" | "upload";
  sourceUrl: string | null;
  hasProcessed: boolean;
  options: ImageOptions;
  approved: boolean;
  sort: number;
  width: number | null;
  height: number | null;
  bytes: number | null;
  notes: string[];
  createdAt: string;
};

export type AiResult = {
  name: string;
  description_html: string;
  meta_title: string;
  meta_description: string;
  meta_keyword: string;
  tags: string;
  seo_keyword: string;
  category_ids: number[];
  category_reason: string;
  warnings: string[];
  /** tokens and cost of the request that produced this result (missing on results saved before 2026-12-16) */
  usage?: AiUsage;
};

/** What one AI request used: plain input, cache writes, cache reads (cheap), output; usd = null for a model without a known price. */
export type AiUsage = { input: number; cacheWrite: number; cacheRead: number; output: number; webSearches?: number; usd: number | null; provider?: "anthropic" | "vertex" | "gemini" };

export type SendStatus = "none" | "sending" | "sent" | "error";

/** Price read from the supplier's product page (normalised "18,20"), with the "χωρίς ΦΠΑ" line if the page has one. */
export type SupplierPrice = { raw: string | null; exTax: string | null; loggedIn: boolean; loginError: string | null };

/** Final product fields as edited by the user (draft: everything optional until send). */
export const productFieldsSchema = z.object({
  name: z.string().trim().min(3, "Τουλάχιστον 3 χαρακτήρες").max(255),
  description: z.string().max(65000),
  meta_title: z.string().trim().min(1, "Απαιτείται meta title").max(255),
  meta_description: z.string().trim().max(255),
  meta_keyword: z.string().trim().max(255),
  tag: z.string().trim().max(1000),
  seo_keyword: z
    .string()
    .trim()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Μόνο a-z, 0-9 και - (π.χ. clutch-lifter-501-ttg02)")
    .max(200),
  category_ids: z.array(z.number().int().positive()).min(1, "Επίλεξε τουλάχιστον μία κατηγορία").max(10),
  manufacturer_id: z.number().int().positive().nullable(),
  tax_class_id: z.number().int().positive().nullable(),
  stock_status_id: z.number().int().positive().nullable(),
  /** NET price stored in OpenCart (without VAT). */
  price: z.number().min(0).max(1_000_000),
  quantity: z.number().int().min(0).max(1_000_000),
});
export type ProductFields = z.infer<typeof productFieldsSchema>;
export type ProductFieldsDraft = Partial<ProductFields>;

export type ItemWork = {
  itemId: number;
  searchQuery: string | null;
  searchUrl: string | null;
  candidates: Candidate[] | null;
  searchedAt: string | null;
  searchError: string | null;
  supplierUrl: string | null;
  supplierTitle: string | null;
  supplierText: string | null;
  supplierImages: string[];
  supplierPrice: SupplierPrice | null;
  ai: AiResult | null;
  aiModel: string | null;
  aiAt: string | null;
  fields: ProductFieldsDraft;
  ready: boolean;
  sendStatus: SendStatus;
  ocProductId: number | null;
  sentAt: string | null;
  sendError: string | null;
  sendResponse: unknown;
};
