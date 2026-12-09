export type OcStatus = "unchecked" | "new" | "exists" | "possible_duplicate";

export type OcMatch = {
  product_id: number;
  model: string;
  sku: string;
  status: number;
  name: string | null;
  matched_on?: string;
  /** net price in OpenCart (bridge ≥ 2.1) */
  price?: number;
  tax_class_id?: number;
  special?: { price: number; date_end: string | null } | null;
};

/** What the user decided to do with a catalogue line. "create" = selected (queue). */
export type Decision = "none" | "ignore" | "later";

export type Scan = {
  id: string;
  supplierId: string;
  fileName: string;
  fileSha256: string;
  fileSize: number;
  pageCount: number;
  codePattern: string;
  lastCheckedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ScanItem = {
  id: number;
  scanId: string;
  code: string;
  codeNorm: string;
  pages: number[];
  titleDetected: string;
  title: string;
  priceRaw: string | null;
  context: string;
  source: "pdf" | "manual";
  ocStatus: OcStatus;
  ocMatches: OcMatch[];
  selected: boolean;
  decision: Decision;
  /** code as it will be stored in the shop (with invoice prefix, e.g. "501-TTG02"); null = same as code */
  ocCode: string | null;
  /** suggested full shop code (from the prefix the same code family uses in the shop) */
  ocCodeHint: string | null;
  /** Final price WITH VAT chosen by the user (overrides the supplier rule). */
  priceOverride: number | null;
  /** Same code also present in other scans (id + whether selected there). */
  otherScans: { scanId: string; fileName: string; selected: boolean }[];
};

export type ScanSummary = Scan & {
  supplierName: string;
  extractedPages: number;
  counts: { total: number; new: number; exists: number; possibleDuplicate: number; unchecked: number; selected: number };
};
