import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { IconQueue } from "@/components/icons";
import { EmptyState, PageTitle, Skeleton } from "@/components/ui";
import { QueueTable } from "@/components/work/queue-table";
import { itemPriceCheck, lacksPrice, titleSuffixForItem } from "@/lib/work/compose";
import { listQueue } from "@/lib/work/repository";
import { needsTitleFix } from "@/lib/work/title";

async function Queue({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const rows = listQueue().map((r) => ({
    ...r,
    priceCheck: r.sendStatus === "sent" ? null : itemPriceCheck(r.itemId),
    noPrice: r.sendStatus !== "sent" && r.sendStatus !== "sending" && r.hasSupplierPage && lacksPrice(r.itemId),
    titleFix: r.sendStatus !== "sent" && !!r.name && needsTitleFix(r.name, titleSuffixForItem(r.itemId) ?? ""),
  }));
  const scan = (await searchParams).scan;
  if (rows.length === 0)
    return (
      <EmptyState
        icon={<IconQueue />}
        title="Η ουρά είναι άδεια"
        action={
          <Link href="/scans" className="btn-primary">
            Άνοιγμα καταλόγων
          </Link>
        }
      >
        Άνοιξε έναν κατάλογο PDF και τσέκαρε τους <b>νέους</b> κωδικούς που θέλεις να καταχωρίσεις.
      </EmptyState>
    );
  return <QueueTable rows={rows} scan={typeof scan === "string" ? scan : null} />;
}

export default function WorkPage({ searchParams }: PageProps<"/work">) {
  return (
    <>
      <PageTitle
        title="Ουρά εργασίας"
        subtitle="Κάθε προϊόν περνά από 4 βήματα: προμηθευτής → εικόνες → κείμενα → αποστολή (πάντα ανενεργό, status=0)."
      />
      <Suspense fallback={<Skeleton lines={6} />}>
        <Queue searchParams={searchParams} />
      </Suspense>
    </>
  );
}
