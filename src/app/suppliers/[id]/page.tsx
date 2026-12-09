import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Notice, PageTitle, Skeleton } from "@/components/ui";
import { SupplierEditor, type EditorReference } from "@/components/suppliers/supplier-editor";
import { getCachedReference } from "@/lib/opencart/reference-cache";
import { getSupplier } from "@/lib/suppliers/repository";
import { emptyProfile } from "@/lib/suppliers/schema";
import { credentialEnvNames, hasCredentials } from "@/lib/suppliers/session";

async function Editor({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const isNew = id === "new";
  const stored = isNew ? null : getSupplier(id);
  if (!isNew && !stored) notFound();

  const ref = getCachedReference();
  let reference: EditorReference | null = null;
  if (ref) {
    const lang = ref.data.default_language_id ?? ref.data.languages[0]?.language_id;
    reference = {
      manufacturers: ref.data.manufacturers.map((m) => ({ id: m.manufacturer_id, label: m.name })),
      categories: ref.data.categories
        .filter((c) => c.language_id === lang)
        .map((c) => ({ id: c.category_id, label: c.path + (c.status ? "" : " (ανενεργή)") })),
      taxClasses: ref.data.tax_classes.map((t) => ({
        id: t.tax_class_id,
        label: `${t.title}${t.rates.length ? ` — ${t.rates.map((r) => (r.type === "P" ? `${r.rate}%` : r.rate)).join("/")}` : ""}`,
      })),
      stockStatuses: ref.data.stock_statuses
        .filter((s) => s.language_id === lang)
        .map((s) => ({ id: s.stock_status_id, label: s.name })),
    };
  }

  return (
    <>
      <PageTitle
        title={isNew ? "Νέος προμηθευτής" : `Προμηθευτής: ${stored!.profile.name}`}
        subtitle={<Link href="/suppliers">← Όλοι οι προμηθευτές</Link>}
      />
      {stored?.invalid && (
        <div className="mb-4">
          <Notice tone="error" title="Το αποθηκευμένο προφίλ δεν περνά τον έλεγχο">{stored.invalid}</Notice>
        </div>
      )}
      {!reference && (
        <div className="mb-4">
          <Notice tone="warn" title="Δεν υπάρχουν δεδομένα αναφοράς από το OpenCart">
            Οι λίστες κατασκευαστών/κατηγοριών/ΦΠΑ θα είναι κενές. Πήγαινε στη <Link className="underline" href="/settings">Σύνδεση OpenCart</Link> και
            πάτα «Ανανέωση δεδομένων αναφοράς».
          </Notice>
        </div>
      )}
      {stored && stored.profile.searchUrlTemplate && (
        <div className="mb-4">
          {hasCredentials(stored.profile) ? (
            <Notice tone="ok" title="Σύνδεση λογαριασμού στο site του προμηθευτή: ρυθμισμένη">
              Αν το site ζητήσει σύνδεση, η εφαρμογή συνδέεται αυτόματα με τα στοιχεία από το .env.local (δεν εμφανίζονται ποτέ εδώ).
            </Notice>
          ) : (
            <Notice tone="info" title="Σύνδεση λογαριασμού στο site του προμηθευτή: όχι">
              Αν το site θέλει σύνδεση πελάτη (B2B), πρόσθεσε στο .env.local τα{" "}
              <code>{credentialEnvNames(stored.profile).user}</code> και <code>{credentialEnvNames(stored.profile).pass}</code> και κάνε
              επανεκκίνηση.
            </Notice>
          )}
        </div>
      )}
      <SupplierEditor initial={stored?.profile ?? emptyProfile()} mode={isNew ? "create" : "update"} reference={reference} />
    </>
  );
}

export default function SupplierPage({ params }: PageProps<"/suppliers/[id]">) {
  return (
    <Suspense fallback={<Skeleton lines={8} />}>
      <Editor params={params} />
    </Suspense>
  );
}
