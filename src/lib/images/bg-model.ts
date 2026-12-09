import "server-only";
import { existsSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { getDataDir } from "@/lib/env";

/**
 * Built-in background removal (no external service, no network):
 * ISNet "general use" segmentation model (Apache-2.0, ~170 MB) run in-process with onnxruntime-node.
 *
 *   image → 1024×1024 RGB, x/max − 0.5 → model → 1024×1024 mask → resized to the image → alpha channel
 *
 * Model file: <CARTFLOW_DATA_DIR>/models/isnet-general-use.onnx (download: npm run bg:model),
 * or CARTFLOW_BG_MODEL_PATH. Same pre/post-processing as rembg's isnet-general-use session.
 */

const SIZE = 1024;

export function bgModelPath(): string {
  const p = process.env.CARTFLOW_BG_MODEL_PATH?.trim() || path.join(getDataDir(), "models", "isnet-general-use.onnx");
  return path.resolve(/*turbopackIgnore: true*/ process.cwd(), p);
}

export function hasBgModel(): boolean {
  return existsSync(bgModelPath());
}

type Ort = typeof import("onnxruntime-node");
type Loaded = { ort: Ort; session: import("onnxruntime-node").InferenceSession };
const g = globalThis as unknown as { __cartflowBgModel?: Promise<Loaded>; __cartflowBgQueue?: Promise<unknown> };

function load(): Promise<Loaded> {
  g.__cartflowBgModel ??= (async () => {
    const ort = await import("onnxruntime-node");
    const session = await ort.InferenceSession.create(bgModelPath(), { graphOptimizationLevel: "all" });
    return { ort, session };
  })().catch((e) => {
    g.__cartflowBgModel = undefined;
    throw e;
  });
  return g.__cartflowBgModel;
}

/** Returns a PNG of the (EXIF-rotated) image with the background made transparent. */
export async function removeBackgroundLocal(input: Buffer): Promise<Buffer> {
  if (!hasBgModel()) throw new Error(`Λείπει το μοντέλο αφαίρεσης φόντου (${bgModelPath()}). Τρέξε: npm run bg:model`);
  // one image at a time: the model needs ~1 GB RAM while running
  const run = (g.__cartflowBgQueue ?? Promise.resolve()).catch(() => {}).then(() => infer(input));
  g.__cartflowBgQueue = run;
  return run;
}

async function infer(input: Buffer): Promise<Buffer> {
  const { ort, session } = await load();
  const base = sharp(input, { limitInputPixels: 100_000_000, animated: false }).rotate();
  const { data: rgb, info } = await base.clone().removeAlpha().raw().toBuffer({ resolveWithObject: true });

  const { data: small } = await sharp(rgb, { raw: { width: info.width, height: info.height, channels: 3 } })
    .resize(SIZE, SIZE, { fit: "fill", kernel: "lanczos3" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  let max = 1e-6;
  for (let i = 0; i < small.length; i++) if (small[i] > max) max = small[i];
  const plane = SIZE * SIZE;
  const chw = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    chw[i] = small[i * 3] / max - 0.5;
    chw[plane + i] = small[i * 3 + 1] / max - 0.5;
    chw[2 * plane + i] = small[i * 3 + 2] / max - 0.5;
  }

  const feeds = { [session.inputNames[0]]: new ort.Tensor("float32", chw, [1, 3, SIZE, SIZE]) };
  const out = await session.run(feeds, [session.outputNames[0]]);
  const pred = out[session.outputNames[0]].data as Float32Array;

  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < plane; i++) {
    if (pred[i] < lo) lo = pred[i];
    if (pred[i] > hi) hi = pred[i];
  }
  const span = hi - lo || 1;
  const mask8 = Buffer.alloc(plane);
  for (let i = 0; i < plane; i++) mask8[i] = Math.round(((pred[i] - lo) / span) * 255);

  const alpha = await sharp(mask8, { raw: { width: SIZE, height: SIZE, channels: 1 } })
    .resize(info.width, info.height, { fit: "fill", kernel: "lanczos3" })
    .extractChannel(0) // sharp would otherwise expand the grey mask to 3 channels
    .raw()
    .toBuffer();
  if (alpha.length !== info.width * info.height) throw new Error("Μη αναμενόμενο μέγεθος μάσκας.");
  return sharp(rgb, { raw: { width: info.width, height: info.height, channels: 3 } })
    .joinChannel(alpha, { raw: { width: info.width, height: info.height, channels: 1 } })
    .png()
    .toBuffer();
}
