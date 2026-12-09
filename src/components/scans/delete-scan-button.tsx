"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { deleteScanAction } from "@/app/actions/scans";

export function DeleteScanButton({ scanId }: { scanId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      className="btn-danger"
      disabled={pending}
      onClick={() => {
        if (!confirm("Διαγραφή της σάρωσης και όλων των επιλογών της; (Μόνο τοπικά — δεν αγγίζει το OpenCart.)")) return;
        start(async () => {
          const r = await deleteScanAction(scanId);
          if (r.ok) router.push("/scans");
          else alert(r.error);
        });
      }}
    >
      Διαγραφή σάρωσης
    </button>
  );
}
