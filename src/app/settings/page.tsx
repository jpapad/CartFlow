import { Suspense } from "react";
import { connection } from "next/server";
import { Badge, Notice, PageTitle, Skeleton, formatDate } from "@/components/ui";
import { ConnectionPanel } from "@/components/settings/connection-panel";
import { ReferenceBrowser } from "@/components/settings/reference-browser";
import { SkuChecker } from "@/components/settings/sku-checker";
import { getBridgeConfigStatus } from "@/lib/env";
import { getCachedReference } from "@/lib/opencart/reference-cache";

async function BridgeStatus() {
  await connection();
  const s = getBridgeConfigStatus();
  return (
    <div className="card">
      <div className="label">Ρύθμιση (.env.local)</div>
      {s.configured ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="muted">Host</dt>
          <dd className="font-mono">{s.host}</dd>
          <dt className="muted">Διαδρομή</dt>
          <dd className="font-mono">{s.maskedPath}</dd>
          <dt className="muted">Πρωτόκολλο</dt>
          <dd>
            <Badge tone={s.protocol === "https" ? "ok" : "warn"}>{s.protocol}</Badge>
          </dd>
          <dt className="muted">Token</dt>
          <dd>
            <Badge tone="ok">ορισμένο · {s.tokenLength} χαρακτήρες</Badge>{" "}
            <span className="muted text-xs">(δεν εμφανίζεται ποτέ στον browser)</span>
          </dd>
        </dl>
      ) : (
        <Notice tone="warn" title="Η γέφυρα δεν έχει ρυθμιστεί">
          <ul className="mt-1 list-disc pl-5">
            {s.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <p className="mt-2">
            Αντέγραψε το <code>.env.example</code> σε <code>.env.local</code>, συμπλήρωσε και κάνε restart το{" "}
            <code>npm run dev</code>.
          </p>
        </Notice>
      )}
      <div className="mt-4">
        <ConnectionPanel disabled={!s.configured} />
      </div>
    </div>
  );
}

async function Reference() {
  await connection();
  const ref = getCachedReference();
  if (!ref) {
    return (
      <div className="card">
        <div className="label">Δεδομένα αναφοράς</div>
        <p className="muted text-sm">Δεν έχουν ληφθεί ακόμα. Πάτα «Ανανέωση δεδομένων αναφοράς» παραπάνω.</p>
      </div>
    );
  }
  return (
    <div className="card">
      <div className="mb-3 flex items-center gap-3">
        <div className="label mb-0">Δεδομένα αναφοράς από το OpenCart</div>
        <span className="muted text-xs">τοπικό cache · {formatDate(ref.fetchedAt)}</span>
      </div>
      <ReferenceBrowser data={ref.data} />
    </div>
  );
}

export default function SettingsPage() {
  return (
    <>
      <PageTitle
        title="Σύνδεση OpenCart"
        subtitle="Γέφυρα Φάσης 1: μόνο SELECT. Κανένα αίτημα από αυτή τη σελίδα δεν μπορεί να γράψει στο κατάστημα."
      />
      <div className="space-y-6">
        <Suspense fallback={<Skeleton />}>
          <BridgeStatus />
        </Suspense>
        <div className="card">
          <div className="label">Έλεγχος ύπαρξης κωδικών (check-skus)</div>
          <p className="muted mb-3 text-sm">
            Επικόλλησε κωδικούς (ένας ανά γραμμή ή χωρισμένοι με κόμμα). Ελέγχονται σε <code>model</code> και{" "}
            <code>sku</code> του <code>oc_product</code>.
          </p>
          <SkuChecker />
        </div>
        <Suspense fallback={<Skeleton lines={6} />}>
          <Reference />
        </Suspense>
      </div>
    </>
  );
}
