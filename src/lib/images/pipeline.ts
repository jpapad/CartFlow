import "server-only";
import sharp from "sharp";
import { hasBgModel, removeBackgroundLocal } from "./bg-model";
import { type ImageOptions, OUTPUT_SIZE } from "./pipeline-types";

/**
 * Phase 3 image pipeline (sharp):
 *   EXIF-rotate → (optional) background cleanup → flatten on pure white #FFFFFF →
 *   (optional) trim → fit inside a padded box → exact 1000×1000 white canvas → JPEG.
 *
 * Output is JPEG on purpose: OpenCart 3.0.3.6's image library (system/library/image.php)
 * only resizes JPEG/PNG/GIF. A WebP original would break the shop's thumbnails.
 */

const ACCEPTED = new Set(["jpeg", "png", "webp", "gif", "avif", "tiff", "heif"]);
const MAX_INPUT_PIXELS = 100_000_000;

export class ImageError extends Error {}

export async function inspectImage(buf: Buffer) {
  let meta: Awaited<ReturnType<ReturnType<typeof sharp>["metadata"]>>;
  try {
    meta = await sharp(buf, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  } catch {
    throw new ImageError("Το αρχείο δεν είναι αναγνωρίσιμη εικόνα.");
  }
  if (!meta.format || !ACCEPTED.has(meta.format)) {
    throw new ImageError(`Μη υποστηριζόμενη μορφή εικόνας (${meta.format ?? "άγνωστη"}). Επιτρέπονται JPEG/PNG/WebP/GIF/AVIF/TIFF/HEIF.`);
  }
  if (!meta.width || !meta.height) throw new ImageError("Η εικόνα δεν έχει διαστάσεις.");
  return { format: meta.format, width: meta.width, height: meta.height };
}

/**
 * Optional external background-removal service, e.g. a local rembg server (`rembg s --port 7000`
 * → CARTFLOW_BG_REMOVAL_URL=http://127.0.0.1:7000/api/remove). The image goes as multipart field
 * "file" (rembg's API); the answer must be PNG/WebP with alpha.
 */
async function externalRemoveBackground(input: Buffer): Promise<Buffer> {
  const url = process.env.CARTFLOW_BG_REMOVAL_URL?.trim();
  if (!url) throw new ImageError("Δεν έχει οριστεί CARTFLOW_BG_REMOVAL_URL στο .env.local (εξωτερική αφαίρεση φόντου).");
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(input)]), "image");
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", body: form, signal: AbortSignal.timeout(120_000), redirect: "error" });
  } catch (e) {
    throw new ImageError(`Η υπηρεσία αφαίρεσης φόντου (${url}) δεν απαντά — τρέχει; (${(e as Error).message})`);
  }
  if (!res.ok) throw new ImageError(`Η υπηρεσία αφαίρεσης φόντου απάντησε HTTP ${res.status}.`);
  if (!/image\//i.test(res.headers.get("content-type") ?? "image/")) throw new ImageError("Η υπηρεσία αφαίρεσης φόντου δεν επέστρεψε εικόνα.");
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Replaces the background region that touches the image borders with pure white.
 * Background colour = median of the border pixels; only pixels CONNECTED to the border
 * and within `tolerance` of that colour are changed, so light areas inside the product stay.
 */
function whiteEdges(data: Buffer, width: number, height: number, tolerance: number): { changed: number; bg: number[] } {
  const ch = 4;
  const border: number[][] = [];
  const sample = (x: number, y: number) => {
    const i = (y * width + x) * ch;
    if (data[i + 3] > 10) border.push([data[i], data[i + 1], data[i + 2]]);
  };
  for (let x = 0; x < width; x += 2) {
    sample(x, 0);
    sample(x, height - 1);
  }
  for (let y = 0; y < height; y += 2) {
    sample(0, y);
    sample(width - 1, y);
  }
  if (border.length === 0) return { changed: 0, bg: [255, 255, 255] };
  const median = (k: number) => border.map((p) => p[k]).sort((a, b) => a - b)[Math.floor(border.length / 2)];
  const bg = [median(0), median(1), median(2)];
  // Only treat light, low-saturation borders as "background" (avoid eating a dark product that fills the frame).
  if (Math.min(...bg) < 150 || Math.max(...bg) - Math.min(...bg) > 40) return { changed: 0, bg };

  const tol2 = tolerance * tolerance;
  const near = (i: number) => {
    if (data[i + 3] <= 10) return true;
    const dr = data[i] - bg[0];
    const dg = data[i + 1] - bg[1];
    const db = data[i + 2] - bg[2];
    return dr * dr + dg * dg + db * db <= tol2;
  };
  const seen = new Uint8Array(width * height);
  const stack: number[] = [];
  const pushIf = (x: number, y: number) => {
    const p = y * width + x;
    if (seen[p]) return;
    seen[p] = 1;
    if (near(p * ch)) stack.push(p);
  };
  for (let x = 0; x < width; x++) {
    pushIf(x, 0);
    pushIf(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    pushIf(0, y);
    pushIf(width - 1, y);
  }
  let changed = 0;
  while (stack.length) {
    const p = stack.pop()!;
    const i = p * ch;
    data[i] = data[i + 1] = data[i + 2] = data[i + 3] = 255;
    changed++;
    const x = p % width;
    const y = (p - x) / width;
    if (x > 0) pushIf(x - 1, y);
    if (x < width - 1) pushIf(x + 1, y);
    if (y > 0) pushIf(x, y - 1);
    if (y < height - 1) pushIf(x, y + 1);
  }
  return { changed, bg };
}

export type ProcessResult = { buffer: Buffer; width: number; height: number; notes: string[] };

export async function processImage(input: Buffer, opts: ImageOptions): Promise<ProcessResult> {
  const info0 = await inspectImage(input);
  const notes: string[] = [];
  if (Math.max(info0.width, info0.height) < 500) {
    notes.push(`Μικρή αρχική εικόνα (${info0.width}×${info0.height}) — θα μεγεθυνθεί και μπορεί να είναι θολή.`);
  }

  let src = input;
  if (opts.background === "ai" && !hasBgModel()) {
    // default mode but the model file is missing: never fail the import, fall back to the classic cleanup
    opts = { ...opts, background: "white-edges" };
    notes.push("Το μοντέλο AI λείπει (npm run bg:model) — χρησιμοποιήθηκε λεύκανση από τις άκρες.");
  }
  if (opts.background === "ai") {
    try {
      src = await removeBackgroundLocal(input);
    } catch (e) {
      throw new ImageError(`Αφαίρεση φόντου (AI): ${(e as Error).message}`);
    }
    notes.push("Φόντο: αφαίρεση με AI (τοπικά).");
  }
  if (opts.background === "external") {
    src = await externalRemoveBackground(input);
    notes.push("Φόντο: εξωτερική υπηρεσία.");
  }

  // Work at most at 2000px — output is 1000px anyway.
  const { data, info } = await sharp(src, { limitInputPixels: MAX_INPUT_PIXELS, animated: false })
    .rotate()
    .resize(2000, 2000, { fit: "inside", withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  if (opts.background === "white-edges") {
    const r = whiteEdges(data, info.width, info.height, opts.tolerance);
    const pct = (100 * r.changed) / (info.width * info.height);
    notes.push(
      r.changed
        ? `Φόντο: ${pct.toFixed(0)}% των pixel έγινε λευκό (αρχικό φόντο rgb(${r.bg.join(",")})).`
        : "Φόντο: δεν εντοπίστηκε ανοιχτόχρωμο ενιαίο φόντο — έμεινε ως έχει.",
    );
  }

  let flat = await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
    .flatten({ background: "#ffffff" })
    .png()
    .toBuffer();

  if (opts.trim) {
    try {
      const trimmed = await sharp(flat).trim({ background: "#ffffff", threshold: 12 }).png().toBuffer({ resolveWithObject: true });
      if (trimmed.info.width > 10 && trimmed.info.height > 10) flat = trimmed.data;
    } catch {
      notes.push("Trim: δεν εφαρμόστηκε (ενιαίο χρώμα).");
    }
  }

  const inner = Math.max(100, Math.round(OUTPUT_SIZE * (1 - (2 * opts.padding) / 100)));
  const before = (OUTPUT_SIZE - inner) >> 1;
  const after = OUTPUT_SIZE - inner - before;
  const buffer = await sharp(flat)
    .resize(inner, inner, { fit: "contain", background: "#ffffff", kernel: "lanczos3" })
    .extend({ top: before, bottom: after, left: before, right: after, background: "#ffffff" })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: opts.quality, mozjpeg: true, chromaSubsampling: "4:4:4" })
    .toBuffer();

  return { buffer, width: OUTPUT_SIZE, height: OUTPUT_SIZE, notes };
}
