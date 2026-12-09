import { z } from "zod";

/** Shared (client + server) image-processing options. See pipeline.ts. */
export const imageOptionsSchema = z.object({
  /** none | white-edges (flood-fill the background connected to the borders) | ai (built-in model, bg-model.ts) | external (CARTFLOW_BG_REMOVAL_URL) */
  background: z.enum(["none", "white-edges", "ai", "external"]).default("ai"),
  /** colour distance (0–120) used by white-edges */
  tolerance: z.number().int().min(0).max(120).default(28),
  trim: z.boolean().default(true),
  /** white margin around the product, % of the side */
  padding: z.number().min(0).max(30).default(6),
  quality: z.number().int().min(60).max(100).default(88),
});
export type ImageOptions = z.infer<typeof imageOptionsSchema>;
export const DEFAULT_IMAGE_OPTIONS: ImageOptions = imageOptionsSchema.parse({});
export const OUTPUT_SIZE = 1000;
