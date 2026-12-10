/**
 * Shop title convention (set by the shop owner):
 *
 *   «Περιέλιξη PIAGGIO BEVERLY / GILERA NEXUS / X9 500 - MTX»
 *
 *  - Greek words: lower case with accents, only the first letter of the title capital
 *  - Latin words (brands, models) and codes: UPPER CASE
 *  - supplier suffix at the end, after " - "
 *
 * Accents cannot be derived from an all-caps catalogue title; `baseTitle` gives the unaccented
 * form, the AI (see ai/titles.ts) adds accents and is checked against it with `sameLetters`.
 */

const GREEK = /[Ͱ-Ͽἀ-῿]/;
const LETTER = /\p{L}/u;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Removes a trailing supplier suffix in any form: "… MTX", "… - MTX", "…-MTX", "… – MTX". */
export function stripSuffix(name: string, suffix: string): string {
  const s = name.replace(/\s+/g, " ").trim();
  if (!suffix) return s;
  return s.replace(new RegExp(`\\s*[-–—]?\\s*${esc(suffix.trim())}$`, "iu"), "").trim();
}

/**
 * Also removes catalogue abbreviations of the manufacturer at the end (supplier aliases, e.g. «… TW»
 * when the suffix is TAIWAN), so the title does not end «… TW - TAIWAN».
 */
export function dropTrailing(name: string, drop: string[], suffix = ""): string {
  let s = name;
  for (let i = 0; i < 3; i++) {
    const before = s;
    // whole word only: «… TW» / «… - TW», never the end of «…GTW»
    for (const d of drop) if (d.trim()) s = s.replace(new RegExp(`(?:\\s*[-–—]\\s*|\\s+)${esc(d.trim())}$`, "iu"), "").trim();
    if (suffix) s = stripSuffix(s, suffix);
    if (s === before) break;
  }
  return s;
}

/** Puts the suffix at the end as " - SUFFIX" (exactly once). */
export function withSuffix(name: string, suffix: string): string {
  const base = stripSuffix(name, suffix);
  return suffix.trim() ? `${base} - ${suffix.trim()}` : base;
}

function lowerGreek(w: string): string {
  // final sigma at the end of a word part (also before "/", ")", "-" …)
  return w.toLocaleLowerCase("el").replace(/σ(?=$|[^\p{L}])/gu, "ς");
}

/** Catalogue title → shop convention, without accents. */
export function baseTitle(raw: string, suffix: string, drop: string[] = []): string {
  const words = dropTrailing(stripSuffix(raw, suffix), drop, suffix).split(" ").filter(Boolean);
  let seenLetter = false;
  const out = words.map((w) => {
    const isGreek = GREEK.test(w);
    const first = !seenLetter && LETTER.test(w);
    if (LETTER.test(w)) seenLetter = true;
    if (!isGreek) return w.toLocaleUpperCase("en");
    const l = lowerGreek(w);
    if (!first) return l;
    const i = l.search(/\p{L}/u);
    return l.slice(0, i) + l.charAt(i).toLocaleUpperCase("el") + l.slice(i + 1);
  });
  return withSuffix(out.join(" "), suffix);
}

/** Same letters ignoring case, accents, final sigma and spacing around the suffix dash. */
export function letterKey(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLocaleUpperCase("el")
    .replace(/[-–—]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when `candidate` differs from `reference` only in case/accents (no word added, removed or changed). */
export function sameLetters(candidate: string, reference: string): boolean {
  return letterKey(candidate) === letterKey(reference);
}

const noAccents = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC");

/** Greek words of 4+ letters with no accent at all → accents are missing (all-caps catalogue text). */
export function missingAccents(name: string): boolean {
  return name.split(/[^\p{L}]+/u).some((w) => w.length >= 4 && /^[\u0370-\u03FF]+$/.test(w) && w === noAccents(w) && w !== w.toLocaleUpperCase("el"));
}

/**
 * Does the title need fixing? Tolerant on purpose (short Greek acronyms like «ΦΙΣ» may stay capital):
 * wrong suffix format, lower-case Latin, an all-caps Greek word of 4+ letters, a lower-case first
 * letter, or missing Greek accents.
 */
export function needsTitleFix(name: string, suffix: string): boolean {
  const clean = name.replace(/\s+/g, " ").trim();
  if (suffix.trim() && (!clean.endsWith(` - ${suffix.trim()}`) || stripSuffix(stripSuffix(clean, suffix), suffix) !== stripSuffix(clean, suffix)))
    return true;
  const words = stripSuffix(clean, suffix).split(/[^\p{L}]+/u).filter(Boolean);
  if (words.some((w) => !GREEK.test(w) && w !== w.toLocaleUpperCase("en"))) return true;
  if (words.some((w) => GREEK.test(w) && w.length >= 4 && w === w.toLocaleUpperCase("el"))) return true;
  const firstLetter = clean.match(/\p{L}/u)?.[0];
  if (firstLetter && firstLetter !== firstLetter.toLocaleUpperCase("el")) return true;
  return missingAccents(clean);
}
