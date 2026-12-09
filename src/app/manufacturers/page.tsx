import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { ManufacturerLogos } from "@/components/manufacturers/manufacturer-logos";
import { Notice, PageTitle, Skeleton } from "@/components/ui";
import { aiConfigured } from "@/lib/ai/enrich";
import { getShopBase } from "@/lib/env";
import { listLogoChanges } from "@/lib/manufacturers/changes";
import { getCachedReference } from "@/lib/opencart/reference-cache";

async function Content() {
  await connection();
  const ref = getCachedReference();
  if (!ref)
    return (
      <Notice tone="warn" title="Δεν υπάρχουν δεδομένα αναφοράς">
        Πήγαινε στη <Link className="underline" href="/settings">Σύνδεση OpenCart</Link> και πάτα «Ανανέωση δεδομένων αναφοράς».
      </Notice>
    );
  const base = getShopBase();
  const supportsLogos = ref.data.manufacturers.some((m) => m.image !== undefined) || ref.data.manufacturers.length === 0;
  return (
    <>
      {!supportsLogos && (
        <div className="mb-4">
          <Notice tone="warn" title="Η γέφυρα στο e-shop δεν δίνει λογότυπα ακόμη">
            Ανέβασε το νέο zip της γέφυρας (v2.4) και κάνε «Ανανέωση δεδομένων αναφοράς». Μέχρι τότε δεν φαίνονται και δεν αλλάζουν λογότυπα.
          </Notice>
        </div>
      )}
      <ManufacturerLogos
        manufacturers={ref.data.manufacturers.map((m) => ({
          id: m.manufacturer_id,
          name: m.name,
          image: m.image ?? null,
          imageUrl: m.image && base ? `${base}image/${m.image}` : null,
        }))}
        changes={listLogoChanges()}
        shopImageBase={base ? `${base}image/` : null}
        aiAvailable={aiConfigured()}
        supportsLogos={supportsLogos}
      />
    </>
  );
}

export default function ManufacturersPage() {
  return (
    <>
      <PageTitle
        title="Κατασκευαστές"
        subtitle="Λογότυπα κατασκευαστών του e-shop: προσθήκη ή αντικατάσταση, με επιβεβαίωση και αναίρεση. Τίποτε άλλο δεν αλλάζει."
      />
      <Suspense fallback={<Skeleton lines={8} />}>
        <Content />
      </Suspense>
    </>
  );
}
