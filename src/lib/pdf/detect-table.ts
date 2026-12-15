import { normalizeCode, type DetectedItem, type DetectResult } from "./detect";
import type { PageText, Segment } from "./types";

/**
 * Table-based catalogue reader (price-list layout):
 *
 *   ΓΡΑΝΑΖΙΑ ΕΚΚΕΝΤΡΟΦΟΡΟΥ …            ← section heading (large font)
 *   ΚΩΔΙΚΟΣ  ΜΟΝΤΕΛΟ        ΧΟΝΔΡ.  ΛΙΑΝ. ← header (optional)
 *   TTG02    WAVE 110 (32T)  13,50   23,00 ← one product per row
 *
 * Also plain lists "Κωδικός | Περιγραφή | Χονδρική τιμή" with numeric codes (432-52-617) and
 * descriptions wrapped over several lines (the extra lines above/below the code row are joined).
 *
 * A row is a product when its leftmost cell (in a code column) is a code-like token and the row
 * (or the line right below it, e.g. "TIMH: 6,30 11,00") carries at least one price.
 * Pure function — no I/O.
 */

export type TableOptions = {
  /** which price of the row is "the" price for the pricing rule: last column (retail) or first (wholesale) */
  pricePick: "last" | "first";
};

const PRICE_TOKEN = /\b\d{1,5}(?:\.\d{3})*,\d{2}\b/g;
const CODE_TOKEN = /^(?=[^ ]*\d)(?=[^ ]*[A-Z])[A-Z0-9(][A-Z0-9()*+\-/.]{1,34}$/;
/** all-digit codes with separators ("432-52-617", "12.345.6"); ≥ 5 digits so "16-20"/"07-17" (years) never qualify */
const NUMERIC_CODE = /^\d{2,8}(?:[-./]\d{1,8}){1,3}$/;
const HEADER_RE = /ΚΩΔΙΚΟΣ|ΜΟΝΤΕΛΟ|ΠΕΡΙΓΡΑΦ|ΧΟΝΔΡ|ΛΙΑΝΙΚ|ΑΝΕΥ/;
/** "ΝΕΟ ΕΙΔΟΣ" style flags inside the description cell (often typed with Latin look-alikes) */
const FLAG_RE = /^(ΝΕΟ ΕΙΔΟΣ|ΝΕΟ|NEW|ΠΡΟΣΦΟΡΑ|ΕΞΑΝΤΛΗΘΗΚΕ)!?$/;

/** upper-case, no accents, Latin look-alikes → Greek (for matching labels only) */
const fold = (t: string) =>
  t
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(
      /[ABEHIKMNOPTXYZ]/g,
      (c) => "ΑΒΕΗΙΚΜΝΟΡΤΧΥΖ"["ABEHIKMNOPTXYZ".indexOf(c)],
    )
    .replace(/\s+/g, " ")
    .trim();
const isCodeToken = (t: string) =>
  (CODE_TOKEN.test(t) ||
    (NUMERIC_CODE.test(t) && t.replace(/\D/g, "").length >= 5)) &&
  !t.endsWith(":");
const HEADING_MIN_H = 16;
// supplier letterhead in large font (name, address, phone, e-mail) is not a section heading
const LETTERHEAD_RE = /(^|\s)(ΤΗΛ|TEL|FAX|ΛΕΩΦ|ΟΔΟΣ)[\s.:]|E-?MAIL|@|WWW\.|^\d{3} ?\d{2}(\s|$)|(^|\s)(Α\.?Ε|Ε\.?Π\.?Ε|Ο\.?Ε)\.?$/;
const LEFT_MARGIN_X = 48;

type Line = { y: number; h: number; segs: Segment[] };

function lines(segs: Segment[]): Line[] {
  const sorted = [...segs].sort((a, b) => b.y - a.y || a.x - b.x);
  const out: Line[] = [];
  for (const s of sorted) {
    const l = out.find(
      (l) => Math.abs(l.y - s.y) <= Math.max(4.5, Math.min(l.h, s.h) * 0.45),
    );
    if (l) {
      l.segs.push(s);
      l.h = Math.max(l.h, s.h);
    } else out.push({ y: s.y, h: s.h, segs: [s] });
  }
  for (const l of out) l.segs.sort((a, b) => a.x - b.x);
  return out.sort((a, b) => b.y - a.y);
}

function codeOf(s: Segment): { code: string; rest: string } | null {
  const t = s.t.trim();
  if (/\p{Script=Greek}/u.test(t.split(/\s+/)[0] ?? "")) return null;
  const [first, ...rest] = t.split(/\s+/);
  if (!first || !isCodeToken(first)) return null;
  // "SLS23-SIGNAL SWITCH": a word glued to the code with a hyphen is the name, not part of the code
  const glued = first.match(/^(.*\d[A-Z0-9]*)-([A-Z]{4,})$/);
  if (glued && rest.length)
    return { code: glued[1], rest: [glued[2], ...rest].join(" ") };
  return { code: first, rest: rest.join(" ") };
}

const isPriceOnly = (t: string) =>
  t
    .replace(PRICE_TOKEN, "")
    .replace(/TIMH:?|ΤΙΜΗ:?|€/gi, "")
    .trim()
    .replace(/^\d{1,3}$/, "") === "";

export function detectTable(
  pages: PageText[],
  opts: TableOptions,
): DetectResult {
  const byCode = new Map<string, DetectedItem>();
  let lastHeading = "";

  for (const { page, segments } of pages) {
    const segs = segments.filter((s) => s.t.trim());
    // code columns: x of "ΚΩΔΙΚΟΣ" headers, plus the left margin. If no code is aligned with a header
    // (header centred in its cell, codes left-aligned: x 130 vs 105), the column starts at the left edge
    // of the codes that overlap the header horizontally. Aligned layouts are left exactly as before.
    const colXs = segs
      .filter((s) => /^ΚΩΔΙΚΟΣ/.test(fold(s.t)))
      .map((h) => {
        if (segs.some((s) => Math.abs(h.x - s.x) <= 14 && codeOf(s))) return h.x;
        const xs = segs.filter((s) => codeOf(s) && s.x < h.x && s.x >= h.x - 60 && s.x + s.w >= h.x - 6).map((s) => s.x);
        return xs.length ? Math.min(...xs) : h.x;
      });
    const inCodeCol = (s: Segment) =>
      s.x <= LEFT_MARGIN_X || colXs.some((x) => Math.abs(x - s.x) <= 14);
    const codeColStarts = [
      ...new Set([...colXs.filter((x) => x > LEFT_MARGIN_X), 9999]),
    ].sort((a, b) => a - b);
    const regionEnd = (x: number) =>
      codeColStarts.find((c) => c > x + 20) ?? 9999;

    const headings = segs
      .filter(
        (s) =>
          s.h >= HEADING_MIN_H &&
          /\p{L}{3,}/u.test(s.t) &&
          !HEADER_RE.test(fold(s.t)) &&
          !LETTERHEAD_RE.test(fold(s.t)),
      )
      .sort((a, b) => a.y - b.y);
    const headingAbove = (y: number) => {
      const hs = headings.filter((h) => h.y > y);
      if (!hs.length) return lastHeading;
      const nearest = hs[0];
      // join stacked heading lines ("SPARK PLUG RACING" / "SINGLE IRIDIUM")
      const block = hs.filter(
        (h) => h.y - nearest.y <= Math.max(nearest.h, h.h) * 2.2,
      );
      return block
        .sort((a, b) => b.y - a.y)
        .map((h) => h.t.trim())
        .join(" ");
    };

    const ls = lines(segs);
    // "Κωδικός | Περιγραφή" lists with no price column at all (arrival newsletters, stock lists):
    // a code in the code column is a product even without a price (the price is set by hand later).
    // the description column may be titled after the product line ("Κωδικός | Ιμάντες BANDO | Εικόνα"):
    // any text cell to the right of a "ΚΩΔΙΚΟΣ" header on the same header line counts
    const codeHeaders = segs.filter((s) => /^ΚΩΔΙΚΟΣ/.test(fold(s.t)));
    const hasDescriptionCol = segs.some((s) => /^ΠΕΡΙΓΡΑΦ/.test(fold(s.t)));
    const hasTextCol =
      hasDescriptionCol ||
      codeHeaders.some((h) =>
        segs.some((s) => s !== h && s.x > h.x + h.w && Math.abs(s.y - h.y) <= Math.max(3, h.h * 0.4) && /\p{L}{3,}/u.test(s.t) && !/ΧΟΝΔΡ|ΛΙΑΝΙΚ|ΤΙΜΗ/.test(fold(s.t))),
      );
    const priceless =
      colXs.length > 0 &&
      hasTextCol &&
      !segs.some((s) => /ΧΟΝΔΡ|ΛΙΑΝΙΚ|ΑΝΕΥ|^ΤΙΜΗ|ΤΙΜΗ$/.test(fold(s.t))) &&
      !segs.some((s) => s.t.match(PRICE_TOKEN));
    const priceLabelBelow = (seg: Segment) =>
      segs.some(
        (o) =>
          /^(TIMH|ΤΙΜΗ):?$/i.test(o.t.trim()) &&
          o.y < seg.y &&
          seg.y - o.y <= seg.h * 2.5 &&
          Math.abs(o.x - seg.x) <= 10,
      );
    const isCandidate = (s: Segment) =>
      !!codeOf(s) && (inCodeCol(s) || priceLabelBelow(s));

    type Row = {
      li: number;
      seg: Segment;
      code: string;
      end: number;
      parts: string[];
      prices: string[];
      above: string[];
      below: string[];
      flags: string[];
    };
    const rows: Row[] = [];
    ls.forEach((line, li) => {
      const cands = line.segs.filter(isCandidate);
      for (const [ci, seg] of cands.entries()) {
        const c = codeOf(seg)!;
        const end = Math.min(regionEnd(seg.x), cands[ci + 1]?.x ?? 9999);
        const cells = line.segs.filter(
          (s) => s !== seg && s.x > seg.x && s.x < end,
        );

        let prices =
          [c.rest, ...cells.map((s) => s.t)].join(" ").match(PRICE_TOKEN) ?? [];
        // price on the next line(s) ("TIMH: 6,30 11,00" or a "ΤΙΜΗ" label with the prices below it)
        for (
          let k = li + 1;
          !prices.length && k < ls.length && k <= li + 3;
          k++
        ) {
          const next = ls[k];
          if (line.y - next.y > line.h * 4) break;
          const nsegs = next.segs.filter((s) => s.x >= seg.x - 6 && s.x < end);
          if (nsegs.some(isCandidate)) break;
          prices =
            nsegs
              .map((s) => s.t)
              .join(" ")
              .match(PRICE_TOKEN) ?? [];
        }
        if (!prices.length && !(priceless && inCodeCol(seg))) continue;
        const flagCells = cells.filter((s) => FLAG_RE.test(fold(s.t.trim())));
        rows.push({
          li,
          seg,
          code: c.code,
          end,
          prices,
          parts: [
            c.rest,
            ...cells.filter((s) => !isPriceOnly(s.t) && !flagCells.includes(s)).map((s) => s.t),
          ],
          above: [],
          below: [],
          flags: flagCells.map((s) => s.t.trim()),
        });
      }
    });

    // wrapped description: text-only lines with no code of their own, right above/below a product row,
    // inside that row's description area → joined to the nearest row.
    // Only on pages with a "Περιγραφή" column: in photo/price-list layouts stray lines belong to neighbours.
    // label the cell as the file does ("Μοντέλο" in price lists, "Περιγραφή" otherwise)
    const descLabel = !hasDescriptionCol && segs.some((s) => /^ΜΟΝΤΕΛΟ/.test(fold(s.t))) ? "Μοντέλο" : "Περιγραφή";
    ls.forEach((line, li) => {
      if (!hasDescriptionCol || rows.some((r) => r.li === li)) return;
      for (const s of line.segs) {
        const t = s.t.trim();
        if (
          !t ||
          s.h >= HEADING_MIN_H ||
          isPriceOnly(t) ||
          isCandidate(s) ||
          HEADER_RE.test(fold(t))
        )
          continue;
        let best: Row | null = null;
        let bestD = Infinity;
        for (const r of rows) {
          const d = Math.abs(ls[r.li].y - line.y);
          if (
            s.x <= r.seg.x + 4 ||
            s.x >= r.end ||
            d > Math.max(ls[r.li].h, line.h) * 1.8 ||
            d >= bestD
          )
            continue;
          best = r;
          bestD = d;
        }
        if (!best) continue;
        if (FLAG_RE.test(fold(t))) best.flags.push(t);
        else (line.y > ls[best.li].y ? best.above : best.below).push(t);
      }
    });

    for (const r of rows) {
      const { prices, code: rowCode } = r;
      const line = ls[r.li];
      const c = { code: rowCode };
      let model = [...r.above, ...r.parts, ...r.below]
        .join(" ")
        .replace(PRICE_TOKEN, " ")
        .replace(/\s+/g, " ")
        .trim();
      // "… FEDERAL ΝΕΟ ΕΙΔΟΣ" typed into the description cell itself (often with Latin look-alikes)
      const inlineFlag = model.match(/\s+[NΝ][EΕ][OΟ]\s+[EΕ][IΙ][ΔD][OΟ][ΣS]!?$/i);
      if (inlineFlag) {
        model = model.slice(0, inlineFlag.index).trim();
        r.flags.push("ΝΕΟ ΕΙΔΟΣ");
      }
      {
        const heading = headingAbove(line.y);
        const title = [heading, model]
          .filter(Boolean)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        const price =
          opts.pricePick === "first" ? prices[0] : prices[prices.length - 1];
        const other =
          prices.length > 1
            ? opts.pricePick === "first"
              ? prices[prices.length - 1]
              : prices[0]
            : null;

        const norm = normalizeCode(c.code);
        const ex = byCode.get(norm);
        if (ex) {
          if (!ex.pages.includes(page)) ex.pages.push(page);
          continue;
        }
        const flags = r.flags.map((f) =>
          fold(f) === "ΝΕΟ ΕΙΔΟΣ" ? "ΝΕΟ ΕΙΔΟΣ" : f,
        );
        byCode.set(norm, {
          code: c.code,
          codeNorm: norm,
          pages: [page],
          titleDetected: title.slice(0, 255),
          priceRaw: price ?? null,
          context: [
            heading && `Ενότητα: ${heading}`,
            model && `${descLabel}: ${model}`,
            prices.length ? `Τιμές: ${prices.join(" / ")}` : "Χωρίς τιμή στον κατάλογο",
            other && `(άλλη τιμή: ${other})`,
            flags.length && `Σήμανση: ${flags.join(", ")}`,
          ]
            .filter(Boolean)
            .join(" · ")
            .slice(0, 400),
        });
      }
    }
    const top = headings.at(-1);
    if (top) lastHeading = headingAbove(-1) || lastHeading;
  }
  return { items: [...byCode.values()], pattern: "", generic: false };
}
