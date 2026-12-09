import type { PageText, Segment } from "./types";

/**
 * Detects product codes in extracted catalogue text and guesses an initial title + price for each.
 * Pure function (no I/O). Title/price are HEURISTIC suggestions — the user confirms them in the table.
 */

export type DetectedItem = {
  code: string;
  codeNorm: string;
  pages: number[];
  titleDetected: string;
  priceRaw: string | null;
  context: string;
};

export type DetectResult = { items: DetectedItem[]; error?: string; pattern: string; generic: boolean };

/**
 * Fallback when the supplier has no codePattern: tokens with letters AND digits joined by - . /
 * (e.g. AB-123, 501-TTG02). Deliberately conservative; noisy on some catalogues.
 */
export const GENERIC_CODE_PATTERN = String.raw`\b(?=[A-Z0-9./-]*[A-Z])(?=[A-Z0-9./-]*\d)[A-Z0-9]+(?:[-./][A-Z0-9]+)+\b`;

const PRICE_RE = /(?:€\s*)?\b\d{1,5}(?:\.\d{3})*,\d{2}\s*(?:€|EUR\b)|€\s*\d{1,5}(?:[.,]\d{2})?|\b\d{1,5}\.\d{2}\s*(?:€|EUR\b)/i;
const PRICE_LABEL_RE = /\b(τιμή|τιμη|price|λιανική|λιανικη|χονδρική|χονδρικη)\s*:?\s*/gi;

export function normalizeCode(code: string): string {
  return code.trim().toLocaleUpperCase("el-GR").replace(/\s+/g, "");
}

export function compilePattern(pattern: string): RegExp {
  return new RegExp(pattern, "g");
}

function cleanTitle(s: string): string {
  return s
    .replace(PRICE_RE, " ")
    .replace(PRICE_LABEL_RE, " ")
    .replace(/^[\s\-–—:·•|,.]+|[\s\-–—:·•|,]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function hasLetters(s: string) {
  return /\p{L}{3,}/u.test(s);
}

/** Segments in the same column (horizontal overlap) directly below `seg`, nearest first. */
function below(seg: Segment, all: Segment[], maxLines = 3): Segment[] {
  const out: Segment[] = [];
  let lastY = seg.y;
  const cand = all
    .filter((s) => s.y < seg.y && overlapsX(seg, s))
    .sort((a, b) => b.y - a.y);
  for (const s of cand) {
    if (lastY - s.y > Math.max(seg.h, s.h) * 2.6) break; // paragraph gap
    out.push(s);
    lastY = s.y;
    if (out.length >= maxLines) break;
  }
  return out;
}

function above(seg: Segment, all: Segment[]): Segment | null {
  const cand = all.filter((s) => s.y > seg.y && overlapsX(seg, s)).sort((a, b) => a.y - b.y);
  const s = cand[0];
  return s && s.y - seg.y <= Math.max(seg.h, s.h) * 2.2 ? s : null;
}

function overlapsX(a: Segment, b: Segment) {
  const aw = Math.max(a.w, 40);
  const bw = Math.max(b.w, 40);
  return Math.min(a.x + aw, b.x + bw) - Math.max(a.x, b.x) > Math.min(aw, bw) * 0.3 || Math.abs(a.x - b.x) < 8;
}

export function detectCodes(pages: PageText[], pattern: string): DetectResult {
  const generic = pattern.trim() === "";
  const src = generic ? GENERIC_CODE_PATTERN : pattern;
  let re: RegExp;
  try {
    re = compilePattern(src);
  } catch (e) {
    return { items: [], error: `Μη έγκυρη regex: ${(e as Error).message}`, pattern: src, generic };
  }

  const byCode = new Map<string, DetectedItem>();
  for (const { page, segments } of pages) {
    for (const seg of segments) {
      re.lastIndex = 0;
      const matches = [...seg.t.matchAll(re)].filter((m) => m[0].length > 0);
      if (matches.length === 0) continue;

      for (let mi = 0; mi < matches.length; mi++) {
        const m = matches[mi];
        const code = m[0].trim();
        const norm = normalizeCode(code);
        const existing = byCode.get(norm);
        if (existing) {
          if (!existing.pages.includes(page)) existing.pages.push(page);
          continue;
        }

        // Text belonging to this code on the same segment: up to the next code on the line.
        const start = (m.index ?? 0) + m[0].length;
        const end = mi + 1 < matches.length ? (matches[mi + 1].index ?? seg.t.length) : seg.t.length;
        const before = matches.length === 1 ? seg.t.slice(0, m.index ?? 0) : "";
        let title = cleanTitle(`${before} ${seg.t.slice(start, end)}`);

        const contextParts = [seg.t];
        const next = below(seg, segments).filter((s) => !compilePattern(src).test(s.t));
        if (!hasLetters(title) || title.length < 8) {
          const joined = next
            .map((s) => cleanTitle(s.t))
            .filter(Boolean)
            .join(" ");
          if (hasLetters(joined)) title = joined;
          else {
            const up = above(seg, segments);
            if (up && !compilePattern(src).test(up.t) && hasLetters(up.t)) title = cleanTitle(up.t);
          }
        }
        contextParts.push(...next.map((s) => s.t));

        // Same baseline, to the right, before the next column (e.g. "501-TTG02 ........ 12,50 €").
        const right = segments.filter(
          (s) =>
            s !== seg &&
            Math.abs(s.y - seg.y) <= Math.max(seg.h, s.h) * 0.5 &&
            s.x > seg.x + seg.w &&
            s.x - (seg.x + seg.w) < 260 &&
            !compilePattern(src).test(s.t),
        );
        const priceSrc = [seg.t.slice(start, end), ...right.map((s) => s.t), ...next.map((s) => s.t)].join(" ");
        const price = priceSrc.match(PRICE_RE)?.[0]?.trim() ?? null;

        byCode.set(norm, {
          code,
          codeNorm: norm,
          pages: [page],
          titleDetected: title,
          priceRaw: price,
          context: contextParts.join(" ⏎ ").slice(0, 400),
        });
      }
    }
  }
  return { items: [...byCode.values()], pattern: src, generic };
}
