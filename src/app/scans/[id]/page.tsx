import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { AutoProcess } from "@/components/scans/auto-process";
import { DeleteScanButton } from "@/components/scans/delete-scan-button";
import { DetectPanel } from "@/components/scans/detect-panel";
import { ExtractPanel } from "@/components/scans/extract-panel";
import { PriceHistory } from "@/components/scans/price-history";
import { ResultsTable } from "@/components/scans/results-table";
import { Notice, PageTitle, Skeleton, formatDate } from "@/components/ui";
import { getBridgeConfigStatus, getShopBase } from "@/lib/env";
import { getCachedReference } from "@/lib/opencart/reference-cache";
import { GENERIC_CODE_PATTERN } from "@/lib/pdf/detect";
import { describeRule } from "@/lib/pricing";
import { listPriceChanges } from "@/lib/prices/service";
import { getExtractedPageNumbers, getScan, listItems } from "@/lib/scans/repository";
import { buildResults } from "@/lib/scans/results";
import { getSupplier } from "@/lib/suppliers/repository";

async function Workbench({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const { id } = await params;
  const tabParam = (await searchParams).tab;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const scan = getScan(id);
  if (!scan) notFound();
  const supplier = getSupplier(scan.supplierId)?.profile ?? null;
  const extracted = getExtractedPageNumbers(scan.id);
  const items = listItems(scan.id);
  const bridge = getBridgeConfigStatus();
  const ref = getCachedReference()?.data ?? null;
  const rows = buildResults(items, supplier?.pricing ?? null, ref, !!supplier?.ocCodePrefix);

  const summary = {
    total: rows.length,
    new: rows.filter((r) => r.group === "new").length,
    exists: rows.filter((r) => r.group === "exists").length,
    uncertain: rows.filter((r) => r.group === "uncertain").length,
    lastCheckedAt: scan.lastCheckedAt,
  };
  // Auto-run when pages are missing, nothing was detected yet, or the shop was never checked.
  const needsRun =
    extracted.length < scan.pageCount || items.length === 0 || (bridge.configured && !scan.lastCheckedAt);
  const noPrices = rows.some((r) => r.matches.length > 0 && r.matches.every((m) => m.net == null));

  return (
    <>
      <PageTitle
        title={scan.fileName}
        subtitle={
          <>
            <Link href="/scans">← Κατάλογοι</Link> · <b>{supplier?.name ?? scan.supplierId}</b> · {scan.pageCount} σελίδες ·{" "}
            {formatDate(scan.createdAt)}
            {supplier && (
              <>
                {" "}
                · τιμολόγηση:{" "}
                <Link href={`/suppliers/${supplier.id}`} className="underline decoration-dotted">
                  {describeRule(supplier.pricing)}
                </Link>
              </>
            )}
            {scan.lastCheckedAt && <> · έλεγχος e-shop {formatDate(scan.lastCheckedAt)}</>}
          </>
        }
        actions={<DeleteScanButton scanId={scan.id} />}
      />
      <div className="space-y-4">
        {!supplier && <Notice tone="warn">Ο προμηθευτής «{scan.supplierId}» δεν υπάρχει πια — δεν υπολογίζονται τελικές τιμές.</Notice>}
        {!bridge.configured && <Notice tone="warn">Η γέφυρα OpenCart δεν είναι ρυθμισμένη — οι κωδικοί θα μείνουν «μη ελεγμένοι».</Notice>}
        {!ref && bridge.configured && (
          <Notice tone="warn">
            Δεν υπάρχουν δεδομένα αναφοράς (ΦΠΑ) — πάτα «Ανανέωση» στη <Link href="/settings" className="underline">Σύνδεση OpenCart</Link>, αλλιώς οι
            τιμές e-shop εμφανίζονται χωρίς ΦΠΑ.
          </Notice>
        )}
        {noPrices && (
          <Notice tone="info" title="Η γέφυρα δεν επιστρέφει τιμές">
            Για σύγκριση και αλλαγή τιμών χρειάζεται η νέα έκδοση (2.1) της γέφυρας — δες τις οδηγίες στη Σύνδεση OpenCart.
          </Notice>
        )}

        <AutoProcess scanId={scan.id} pageCount={scan.pageCount} extractedCount={extracted.length} needsRun={needsRun} summary={summary} />

        {rows.length > 0 && (
          <ResultsTable
            scanId={scan.id}
            rows={rows}
            initialTab={typeof tabParam === "string" ? tabParam : undefined}
            prefixMode={!!supplier?.ocCodePrefix}
            shopBase={getShopBase()}
            supplier={supplier ? { searchTransform: supplier.searchTransform, searchUrlTemplate: supplier.searchUrlTemplate } : null}
          />
        )}

        <PriceHistory changes={listPriceChanges({ scanId: scan.id })} />

        <details className="card group">
          <summary className="cursor-pointer text-sm font-semibold select-none">
            Ρυθμίσεις ανάγνωσης <span className="muted font-normal">— χειροκίνητη εξαγωγή σελίδων και μοτίβο κωδικών (για προχωρημένους)</span>
          </summary>
          <div className="mt-4 space-y-6">
            <ExtractPanel scanId={scan.id} pageCount={scan.pageCount} extracted={extracted} />
            <DetectPanel
              scanId={scan.id}
              initialPattern={scan.codePattern}
              supplierPattern={supplier?.codePattern ?? ""}
              genericPattern={GENERIC_CODE_PATTERN}
              extractedCount={extracted.length}
            />
          </div>
        </details>
      </div>
    </>
  );
}

export default function ScanPage({ params, searchParams }: PageProps<"/scans/[id]">) {
  return (
    <Suspense fallback={<Skeleton lines={8} />}>
      <Workbench params={params} searchParams={searchParams} />
    </Suspense>
  );
}
