import { athensDateTime, reportFilter, sentReport } from "@/lib/reports/sent";

/** CSV (Excel, Greek locale: «;» separator, BOM for UTF-8) of the same rows as the /reports page. Local-only via proxy.ts. */
export async function GET(request: Request) {
  const sp = Object.fromEntries(new URL(request.url).searchParams);
  const rows = sentReport(reportFilter(sp));
  const cell = (v: string | number | null) => {
    const s = v == null ? "" : typeof v === "number" ? v.toFixed(2).replace(".", ",") : v;
    // quote always; neutralise formulas (=, +, -, @) so Excel never executes a cell
    return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  const head = ["Κωδικός", "Τίτλος", "Τελική τιμή (€)", "Κατασκευαστής", "Κατηγορίες", "Ποσότητα", "Κατάσταση", "Αρ. προϊόντος e-shop", "Αποστολή", "Προμηθευτής", "Κατάλογος"];
  const lines = rows.map((r) =>
    [
      cell(r.model),
      cell(r.name),
      cell(r.finalPrice),
      cell(r.manufacturer),
      cell(r.categories.join(" | ")),
      r.quantity ?? "",
      cell(r.active ? "Ενεργό" : "Ανενεργό"),
      r.productId,
      cell(athensDateTime(r.sentAt)),
      cell(r.supplier),
      cell(r.catalogue),
    ].join(";"),
  );
  const body = "﻿" + [head.map(cell).join(";"), ...lines].join("\r\n");
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="cartflow-apostoli-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
