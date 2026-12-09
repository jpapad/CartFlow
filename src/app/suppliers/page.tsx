import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { Badge, Notice, PageTitle, Skeleton } from "@/components/ui";
import { getCachedReference } from "@/lib/opencart/reference-cache";
import { listSuppliers } from "@/lib/suppliers/repository";
import { STEP_LABELS } from "@/lib/suppliers/schema";

async function SupplierList() {
  await connection();
  const suppliers = listSuppliers();
  const ref = getCachedReference();
  const manName = (id: number | null) =>
    id == null ? null : (ref?.data.manufacturers.find((m) => m.manufacturer_id === id)?.name ?? `#${id} (δεν βρέθηκε στο cache)`);

  if (suppliers.length === 0) return <p className="muted text-sm">Δεν υπάρχουν προμηθευτές.</p>;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {suppliers.map(({ profile: p, invalid }) => (
        <Link key={p.id} href={`/suppliers/${p.id}`} className="card block hover:border-blue-400">
          <div className="flex items-center gap-2">
            <h2 className="font-semibold">{p.name}</h2>
            <span className="muted font-mono text-xs">{p.id}</span>
            <span className="ml-auto">
              {p.transformVerified ? <Badge tone="ok">κανόνας επιβεβαιωμένος</Badge> : <Badge tone="warn">κανόνας ενδεικτικός</Badge>}
            </span>
          </div>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="muted">Κατασκευαστής</dt>
            <dd>{manName(p.manufacturerId) ?? <span className="muted">— δεν ορίστηκε</span>}</dd>
            <dt className="muted">Εικόνες</dt>
            <dd className="font-mono text-xs">image/{p.imageSubfolder}/</dd>
            <dt className="muted">Κανόνας</dt>
            <dd className="text-xs">{p.searchTransform.map((s) => STEP_LABELS[s.type]).join(" → ") || "—"}</dd>
          </dl>
          {invalid && (
            <div className="mt-2">
              <Notice tone="error" title="Μη έγκυρο αποθηκευμένο προφίλ">{invalid}</Notice>
            </div>
          )}
        </Link>
      ))}
    </div>
  );
}

export default function SuppliersPage() {
  return (
    <>
      <PageTitle
        title="Προφίλ προμηθευτών"
        subtitle="Κάθε κατάλογος PDF αντιστοιχεί σε έναν προμηθευτή. Στο OpenCart αποθηκεύεται πάντα ο ΠΛΗΡΗΣ κωδικός ως model/sku· ο κανόνας μετατροπής αφορά μόνο την αναζήτηση στο site του προμηθευτή."
        actions={
          <Link href="/suppliers/new" className="btn-primary">
            + Νέος προμηθευτής
          </Link>
        }
      />
      <Suspense fallback={<Skeleton />}>
        <SupplierList />
      </Suspense>
    </>
  );
}
