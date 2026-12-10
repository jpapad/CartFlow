import type { SupplierProfile } from "./schema";

/**
 * First supplier profile, inserted once on first run.
 *
 * Search rule confirmed by the user on the Tobaki site (see searchTransform).
 * manufacturerId / category / tax class are intentionally null: pick them from
 * your real OpenCart lists after the first "refresh reference data".
 */
export const TOBAKI_SEED: SupplierProfile = {
  id: "tobaki",
  name: "Tobaki",
  manufacturerId: null,
  manufacturerSource: "fixed",
  manufacturerAliases: [],
  imageSubfolder: "catalog/imports/tobaki",
  defaultCategoryId: null,
  defaultTaxClassId: null,
  defaultStockStatusId: null,
  searchUrlTemplate: "",
  // Initial guess from known codes (501-TTG02, 504-RCL02) — verify on the real catalogue in /scans.
  codePattern: String.raw`\b\d{3}-[A-Z]{2,6}\d{1,4}[A-Z0-9]*\b`,
  // Confirmed on the Tobaki site (2026-11-19): "501-TTG02" is found by searching the stem "TTG".
  searchTransform: [
    { type: "trim" },
    { type: "uppercase" },
    { type: "stripPrefix", pattern: "\\d+-" },
    { type: "stripSuffix", pattern: "\\d+" },
  ],
  sampleCodes: ["501-TTG02", "504-RCL02"],
  transformVerified: true,
  scrape: { resultLink: "", productTitle: "", productDescription: "", productImages: "", productPrice: "" },
  titleSuffix: "TOBAKI",
  defaultQuantity: 10,
  detectMode: "table",
  pricePick: "last",
  ocCodePrefix: true,
  pricing: { priceType: "gross", markupPct: 0, vatPct: 24, rounding: "none" },
  notes:
    "Κανόνας αναζήτησης: αφαίρεση αριθμητικού προθέματος (501-) και αριθμών στο τέλος → κορμός (501-TTG02 → TTG). Στο OpenCart: model = sku = πλήρης κωδικός, ο τίτλος τελειώνει σε «TOBAKI».",
};
