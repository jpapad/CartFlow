import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { Notice, PageTitle, Skeleton } from "@/components/ui";
import { UploadForm } from "@/components/scans/upload-form";
import { listSuppliers } from "@/lib/suppliers/repository";

async function Form() {
  await connection();
  const suppliers = listSuppliers().map((s) => ({ id: s.profile.id, name: s.profile.name, hasPattern: s.profile.codePattern !== "" }));
  if (suppliers.length === 0)
    return (
      <Notice tone="warn">
        Δεν υπάρχει κανένας προμηθευτής. <Link href="/suppliers/new" className="underline">Δημιούργησε έναν πρώτα</Link>.
      </Notice>
    );
  return <UploadForm suppliers={suppliers} />;
}

export default function NewScanPage() {
  return (
    <>
      <PageTitle title="Νέος κατάλογος" subtitle={<Link href="/scans">← Όλοι οι κατάλογοι</Link>} />
      <Suspense fallback={<Skeleton />}>
        <Form />
      </Suspense>
    </>
  );
}
