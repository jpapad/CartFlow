import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { Badge, PageTitle, Skeleton, formatDate } from "@/components/ui";
import { listScans } from "@/lib/scans/repository";

function formatSize(bytes: number) {
  return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
}

async function ScanList() {
  await connection();
  const scans = listScans();
  if (scans.length === 0)
    return (
      <div className="card text-sm">
        Δεν υπάρχουν σαρώσεις ακόμα.{" "}
        <Link href="/scans/new" className="text-blue-600 underline">
          Ανέβασε τον πρώτο κατάλογο
        </Link>
        .
      </div>
    );
  return (
    <div className="card overflow-x-auto p-0">
      <table className="table">
        <thead>
          <tr>
            <th className="pl-4">Κατάλογος</th>
            <th>Προμηθευτής</th>
            <th>Σελίδες</th>
            <th>Κωδικοί</th>
            <th>Στην ουρά</th>
            <th>Τελευταία αλλαγή</th>
          </tr>
        </thead>
        <tbody>
          {scans.map((s) => (
            <tr key={s.id} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.03]">
              <td className="pl-4">
                <Link href={`/scans/${s.id}`} className="font-medium text-blue-700 hover:underline dark:text-blue-400">
                  {s.fileName}
                </Link>
                <div className="muted text-xs">{formatSize(s.fileSize)}</div>
              </td>
              <td>{s.supplierName}</td>
              <td className="text-xs">
                {s.extractedPages} / {s.pageCount} σαρωμένες
              </td>
              <td className="space-x-1 text-xs">
                {s.counts.total === 0 && <span className="muted">—</span>}
                {s.counts.new > 0 && <Badge tone="ok">{s.counts.new} νέα</Badge>}
                {s.counts.exists > 0 && <Badge tone="error">{s.counts.exists} υπάρχουν</Badge>}
                {s.counts.possibleDuplicate > 0 && <Badge tone="warn">{s.counts.possibleDuplicate} πιθανά διπλ.</Badge>}
                {s.counts.unchecked > 0 && <Badge>{s.counts.unchecked} μη ελεγμένα</Badge>}
              </td>
              <td>{s.counts.selected > 0 ? <Badge tone="info">{s.counts.selected}</Badge> : <span className="muted">0</span>}</td>
              <td className="muted text-xs">{formatDate(s.updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function ScansPage() {
  return (
    <>
      <PageTitle
        title="Κατάλογοι PDF"
        subtitle="Κάθε σάρωση αποθηκεύεται τοπικά — μπορείς να κλείσεις τον browser και να συνεχίσεις αργότερα."
        actions={
          <Link href="/scans/new" className="btn-primary">
            + Νέος κατάλογος
          </Link>
        }
      />
      <Suspense fallback={<Skeleton lines={4} />}>
        <ScanList />
      </Suspense>
    </>
  );
}
