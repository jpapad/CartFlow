/**
 * Manufacturer from the catalogue title (pure — used on server and client).
 *
 *   "ΑΝΟΡΘΩΤΗΣ AGILITY 300/ X-TOWN 125-300 16-20 6Κ MTX" → MTX
 *
 * 1. any word / 2–3-word phrase of the title that IS a shop manufacturer, or a supplier alias of one
 *    (e.g. «TW» → TAIWAN) — closest to the end wins
 * 2. otherwise the LAST word, if it looks like a brand: Latin letters (Greek look-alikes such as
 *    «ΜΤΧ» typed in Greek count as Latin), no digits, not a common descriptive word
 *
 * Name comparison = nameKey(): no accents, upper case, Greek look-alikes → Latin, letters/digits only.
 * The bridge's create-manufacturer uses the same key, so «ΜΤΧ» and «MTX» are the same manufacturer.
 */

const LOOKALIKE: Record<string, string> = {
  Α: "A", Β: "B", Ε: "E", Ζ: "Z", Η: "H", Ι: "I", Κ: "K", Μ: "M", Ν: "N", Ο: "O", Ρ: "P", Τ: "T", Υ: "Y", Χ: "X",
};

/** upper case, no accents, Greek look-alikes → Latin (other Greek letters stay Greek) */
function latinize(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ]/g, (c) => LOOKALIKE[c]);
}

export function nameKey(s: string): string {
  return latinize(s).replace(/[^\p{L}\p{N}]+/gu, "");
}

/** descriptive words that end titles but are never brands (compared after latinize) */
const STOP = new Set(
  [
    "ΣΕΤ", "ΚΙΤ", "KIT", "SET", "ΕΜΠΡΟΣ", "ΠΙΣΩ", "ΑΡΙΣΤΕΡΟ", "ΔΕΞΙ", "ΑΡΙΣΤΕΡΑ", "ΔΕΞΙΑ", "ΜΑΥΡΟ", "ΑΣΠΡΟ",
    "ΚΟΚΚΙΝΟ", "ΜΠΛΕ", "ΝΕΟ", "NEW", "ORIGINAL", "ΓΝΗΣΙΟ", "ΤΕΜ", "ΤΕΜΑΧΙΟ", "ΖΕΥΓΟΣ", "ΤΥΠΟΥ", "TYPE", "ΚΑΙ", "ΜΕ",
    "UNIVERSAL", "RACING", "SPORT", "STD", "STANDARD", "OEM", "ΓΙΑ",
  ].map(latinize),
);

export type ManufacturerOption = { id: number; label: string };
export type ManufacturerHint =
  | { kind: "existing"; id: number; name: string; word: string }
  | { kind: "new"; name: string; word: string };

export type ManufacturerAlias = { word: string; manufacturerId: number };

export function detectManufacturer(
  title: string,
  manufacturers: ManufacturerOption[],
  aliases: ManufacturerAlias[] = [],
): ManufacturerHint | null {
  const words = title
    .split(/[\s,;()[\]{}|]+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}&+]+$/gu, ""))
    .filter(Boolean);
  if (!words.length) return null;

  // 1) known manufacturers, longest phrase first, closest to the end
  const byKey = new Map<string, ManufacturerOption>();
  // supplier aliases first («TW» → TAIWAN); ignored if the manufacturer no longer exists
  for (const a of aliases) {
    const m = manufacturers.find((o) => o.id === a.manufacturerId);
    const k = nameKey(a.word);
    if (m && k && !byKey.has(k)) byKey.set(k, m);
  }
  for (const m of manufacturers) {
    const k = nameKey(m.label);
    if (k.length >= 2 && !/^\d+$/.test(k) && !byKey.has(k)) byKey.set(k, m);
  }
  for (let end = words.length; end > 0; end--) {
    for (let len = Math.min(3, end); len >= 1; len--) {
      const phrase = words.slice(end - len, end).join(" ");
      const m = byKey.get(nameKey(phrase));
      if (m) return { kind: "existing", id: m.id, name: m.label, word: phrase };
    }
  }

  // 2) last word as a new brand
  const last = words[words.length - 1];
  const lat = latinize(last);
  if (STOP.has(lat)) return null;
  if (/\d/.test(lat)) return null; // sizes, years, models ("6Κ", "16-20", "300")
  if (!/^[A-Z][A-Z&+.\-']*[A-Z]$/.test(lat)) return null; // Latin (or look-alike) letters only, ≥ 2 chars
  if (lat.replace(/[^A-Z]/g, "").length < 2) return null;
  return { kind: "new", name: lat, word: last };
}
