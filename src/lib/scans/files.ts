import "server-only";
import { mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { getDataDir } from "@/lib/env";

/** Uploaded catalogues are stored content-addressed: data/uploads/<sha256>.pdf */
export function uploadsDir(): string {
  const dir = path.resolve(/*turbopackIgnore: true*/ process.cwd(), getDataDir(), "uploads");
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function pdfPath(sha256: string): string {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error("invalid file id");
  return path.join(uploadsDir(), `${sha256}.pdf`);
}

export async function removePdf(sha256: string) {
  await rm(pdfPath(sha256), { force: true });
}
