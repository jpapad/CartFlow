import "server-only";
import { readFile } from "node:fs/promises";
import { getDocumentProxy } from "unpdf";
import type { PageText, Segment } from "./types";

type PdfDoc = Awaited<ReturnType<typeof getDocumentProxy>>;

/** Small cache so extracting a big catalogue in chunks doesn't re-parse the whole file every time. */
const globalCache = globalThis as unknown as { __cartflowPdf?: Map<string, Promise<PdfDoc>> };
const cache = (globalCache.__cartflowPdf ??= new Map());
const MAX_OPEN = 2;

export async function openPdf(filePath: string): Promise<PdfDoc> {
  let p = cache.get(filePath);
  if (!p) {
    p = readFile(filePath).then((buf) => getDocumentProxy(new Uint8Array(buf)));
    p.catch(() => cache.delete(filePath));
    cache.set(filePath, p);
    while (cache.size > MAX_OPEN) {
      const oldest = cache.keys().next().value as string;
      const doc = cache.get(oldest);
      cache.delete(oldest);
      doc?.then((d: PdfDoc) => d.loadingTask.destroy()).catch(() => {});
    }
  }
  return p;
}

export async function getPageCountFromBuffer(buf: Uint8Array): Promise<number> {
  const doc = await getDocumentProxy(buf);
  const n = doc.numPages;
  await doc.loadingTask.destroy();
  return n;
}

type RawItem = { str: string; x: number; y: number; w: number; h: number };

/** Groups pdf.js text items into baseline lines, then splits lines at wide gaps (column gutters). */
export function buildSegments(items: RawItem[]): Segment[] {
  const sorted = items
    .filter((i) => i.str.trim() !== "")
    .sort((a, b) => b.y - a.y || a.x - b.x);

  const lines: RawItem[][] = [];
  for (const it of sorted) {
    const line = lines[lines.length - 1];
    const tol = Math.max(1.5, Math.min(it.h, line?.[0].h ?? it.h) * 0.45);
    if (line && Math.abs(line[0].y - it.y) <= tol) line.push(it);
    else lines.push([it]);
  }

  const segments: Segment[] = [];
  for (const line of lines) {
    line.sort((a, b) => a.x - b.x);
    let cur: { parts: string[]; x: number; y: number; end: number; h: number } | null = null;
    const flush = () => {
      if (!cur) return;
      const t = cur.parts.join("").replace(/\s+/g, " ").trim();
      if (t) segments.push({ t, x: round(cur.x), y: round(cur.y), w: round(cur.end - cur.x), h: round(cur.h) });
      cur = null;
    };
    for (const it of line) {
      const size = Math.max(it.h, 1);
      if (cur) {
        const gap = it.x - cur.end;
        if (gap > size * 2.2) {
          flush();
        } else {
          cur.parts.push(gap > size * 0.12 && !cur.parts[cur.parts.length - 1]?.endsWith(" ") ? " " : "", it.str);
          cur.end = Math.max(cur.end, it.x + it.w);
          cur.h = Math.max(cur.h, it.h);
          continue;
        }
      }
      cur = { parts: [it.str], x: it.x, y: it.y, end: it.x + it.w, h: it.h };
    }
    flush();
  }
  return segments;
}

function round(n: number) {
  return Math.round(n * 10) / 10;
}

export async function extractPage(doc: PdfDoc, pageNo: number): Promise<PageText> {
  const page = await doc.getPage(pageNo);
  try {
    const content = await page.getTextContent();
    const items: RawItem[] = [];
    for (const it of content.items) {
      if (!("str" in it)) continue;
      const [a, b, , , e, f] = it.transform as number[];
      const h = it.height || Math.hypot(a, b);
      items.push({ str: it.str, x: e, y: f, w: it.width, h });
    }
    return { page: pageNo, segments: buildSegments(items) };
  } finally {
    page.cleanup();
  }
}
