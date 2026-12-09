import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isAllowedHost } from "@/lib/local-host";
import { getPageCountFromBuffer } from "@/lib/pdf/extract";
import { createScan } from "@/lib/scans/repository";
import { pdfPath, uploadsDir } from "@/lib/scans/files";
import { getSupplier } from "@/lib/suppliers/repository";

/**
 * Streams an uploaded catalogue PDF straight to disk (no in-memory buffering, no 10MB proxy cap).
 * Request: POST /api/pdf-upload?supplier=<id>&name=<file name>   body = raw PDF bytes
 * This route is excluded from proxy.ts, so it repeats the local-only host check.
 */
const MAX_BYTES = 400 * 1024 * 1024;

const json = (status: number, body: unknown) => Response.json(body, { status });

export async function POST(request: Request) {
  if (!isAllowedHost(request.headers.get("host"))) return new Response("CartFlow: local access only.", { status: 403 });
  // Browsers always send Origin on cross-site POSTs: reject anything not coming from this app.
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      if (new URL(origin).host !== request.headers.get("host")) return json(403, { error: "Cross-origin upload rejected." });
    } catch {
      return json(403, { error: "Bad origin." });
    }
  }

  const url = new URL(request.url);
  const supplierId = url.searchParams.get("supplier") ?? "";
  const name = (url.searchParams.get("name") ?? "catalogue.pdf").replace(/[\\/\0]/g, "_").slice(0, 200);
  const supplier = /^[a-z0-9-]{2,40}$/.test(supplierId) ? getSupplier(supplierId) : null;
  if (!supplier) return json(400, { error: "Άγνωστος προμηθευτής." });

  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) return json(413, { error: `Το αρχείο ξεπερνά τα ${MAX_BYTES / 1024 / 1024}MB.` });
  if (!request.body) return json(400, { error: "Κενό αίτημα." });

  const tmp = path.join(uploadsDir(), `.upload-${randomUUID()}.tmp`);
  const hash = createHash("sha256");
  let size = 0;
  const t0 = Date.now();
  const log = (msg: string) => console.log(`[cartflow] upload "${name}": ${msg} (+${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  log(`started, declared ${(declared / 1024 / 1024).toFixed(1)}MB`);
  try {
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > MAX_BYTES) return cb(new Error("too_large"));
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(request.body as import("node:stream/web").ReadableStream), counter, createWriteStream(tmp));

    log(`received ${(size / 1024 / 1024).toFixed(1)}MB`);

    const buf = await readFile(tmp);
    // The PDF spec allows junk before the header, within the first 1024 bytes.
    if (!buf.subarray(0, 1024).toString("latin1").includes("%PDF-")) {
      await rm(tmp, { force: true });
      log("rejected: not a PDF");
      return json(415, { error: "Το αρχείο δεν είναι PDF." });
    }
    let pageCount: number;
    try {
      pageCount = await getPageCountFromBuffer(new Uint8Array(buf));
    } catch (e) {
      await rm(tmp, { force: true });
      log(`rejected: unreadable PDF (${(e as Error).message})`);
      return json(422, {
        error: `Το PDF δεν μπορεί να διαβαστεί (κατεστραμμένο ή κλειδωμένο με κωδικό;). Λεπτομέρεια: ${(e as Error).message}`,
      });
    }
    log(`parsed, ${pageCount} pages`);

    const sha = hash.digest("hex");
    const dest = pdfPath(sha);
    const already = await stat(dest).then(() => true).catch(() => false);
    if (already) await rm(tmp, { force: true });
    else await rename(tmp, dest);
    log("stored");

    const scanId = createScan({
      supplierId: supplier.profile.id,
      fileName: name,
      fileSha256: sha,
      fileSize: size,
      pageCount,
      codePattern: supplier.profile.codePattern,
    });
    return json(200, { scanId, pageCount, size });
  } catch (e) {
    await rm(tmp, { force: true });
    log(`failed after ${(size / 1024 / 1024).toFixed(1)}MB: ${(e as Error).message}`);
    if ((e as Error).message === "too_large") return json(413, { error: `Το αρχείο ξεπερνά τα ${MAX_BYTES / 1024 / 1024}MB.` });
    console.error("[cartflow] upload failed", e);
    return json(500, { error: "Αποτυχία ανεβάσματος." });
  }
}
