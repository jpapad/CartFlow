import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { PageTitle, Skeleton, formatDate } from "@/components/ui";
import { ProgressBar, SEGMENTS } from "@/components/scans/scan-progress";
import { scanProgress, type ScanProgress } from "@/lib/scans/progress";
import { listScans } from "@/lib/scans/repository";
import { NewScanButton, ScanDropzone } from "@/components/scans/scan-dropzone";
import { listSuppliers } from "@/lib/suppliers/repository";

type Scan = ReturnType<typeof listScans>[number];
type Stage = "scanning" | "check" | "send" | "work" | "pick" | "done" | "empty";

function stageOf(s: Scan, p: ScanProgress): Stage {
  if (s.extractedPages < s.pageCount) return "scanning";
  if (s.counts.unchecked > 0) return "check";
  if (p.ready > 0) return "send";
  if (p.inProgress > 0) return "work";
  if (p.notStarted > 0) return "pick";
  return p.sent > 0 ? "done" : "empty";
}

function nextStep(s: Scan, p: ScanProgress, stage: Stage) {
  switch (stage) {
    case "scanning":
      return { href: `/scans/${s.id}`, label: `Συνέχεια σάρωσης (${s.extractedPages}/${s.pageCount})`, primary: true };
    case "check":
      return { href: `/scans/${s.id}`, label: `Έλεγχος κωδικών (${s.counts.unchecked})`, primary: true };
    case "send":
      return { href: `/work?scan=${s.id}`, label: `Αποστολή έτοιμων (${p.ready})`, primary: true };
    case "work":
      return { href: `/work?scan=${s.id}`, label: `Συνέχεια (${p.inProgress})`, primary: true };
    case "pick":
      return { href: `/scans/${s.id}`, label: `Επιλογή κωδικών (${p.notStarted})`, primary: true };
    default:
      return { href: `/scans/${s.id}`, label: "Άνοιγμα", primary: false };
  }
}

function relative(iso: string): string {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return "σήμερα";
  if (days === 1) return "χθες";
  if (days < 30) return `πριν ${days} ημέρες`;
  const months = Math.floor(days / 30);
  return months === 1 ? "πριν 1 μήνα" : `πριν ${months} μήνες`;
}

const STAGE_BADGE: Partial<Record<Stage, { text: string; cls: string }>> = {
  done: { text: "✓ Ολοκληρώθηκε", cls: "text-emerald-700 dark:text-emerald-400" },
  empty: { text: "Χωρίς νέους κωδικούς", cls: "muted" },
};

type Filter = "active" | "done" | "all";

async function ScanList({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const filter: Filter = one("show") === "done" ? "done" : one("show") === "all" ? "all" : "active";
  const supplier = one("supplier");
  const q = one("q").trim().toLocaleLowerCase("el");

  const scans = listScans();
  const dropzone = (
    <ScanDropzone suppliers={listSuppliers().map((x) => ({ id: x.profile.id, name: x.profile.name, hasPattern: x.profile.codePattern !== "" }))} />
  );
  if (scans.length === 0)
    return (
      <div className="card text-sm">
        {dropzone}
        Δεν υπάρχουν κατάλογοι ακόμα.{" "}
        <NewScanButton className="text-blue-600 underline">Ανέβασε τον πρώτο</NewScanButton>.
      </div>
    );

  const progress = scanProgress();
  const empty: ScanProgress = { sent: 0, ready: 0, inProgress: 0, notStarted: 0, later: 0, exists: 0 };
  const all = scans.map((s) => {
    const p = progress.get(s.id) ?? empty;
    const stage = stageOf(s, p);
    return { s, p, stage, finished: stage === "done" || stage === "empty" };
  });
  const suppliers = [...new Set(scans.map((s) => s.supplierName))].sort((a, b) => a.localeCompare(b, "el"));
  const counts = { active: all.filter((x) => !x.finished).length, done: all.filter((x) => x.finished).length, all: all.length };
  const shown = all
    .filter((x) => (filter === "all" ? true : filter === "done" ? x.finished : !x.finished))
    .filter((x) => !supplier || x.s.supplierName === supplier)
    .filter((x) => !q || x.s.fileName.toLocaleLowerCase("el").includes(q));

  const link = (patch: Record<string, string>) => {
    const u = new URLSearchParams({ ...(filter !== "active" ? { show: filter } : {}), ...(supplier ? { supplier } : {}), ...(q ? { q } : {}), ...patch });
    for (const [k, v] of [...u]) if (!v) u.delete(k);
    const s = u.toString();
    return s ? `/scans?${s}` : "/scans";
  };

  return (
    <>
      {dropzone}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex rounded-xl border border-line p-0.5 text-sm">
          {(
            [
              ["active", "Σε εξέλιξη"],
              ["done", "Ολοκληρωμένοι"],
              ["all", "Όλοι"],
            ] as const
          ).map(([k, label]) => (
            <Link
              key={k}
              href={link({ show: k === "active" ? "" : k })}
              className={`rounded-lg px-3 py-1.5 ${filter === k ? "bg-primary-soft font-medium text-primary-text" : "muted hover:text-foreground"}`}
            >
              {label} <span className="tabular-nums opacity-70">{counts[k]}</span>
            </Link>
          ))}
        </div>
        <form action="/scans" className="ml-auto flex items-center gap-2">
          {filter !== "active" && <input type="hidden" name="show" value={filter} />}
          <select name="supplier" defaultValue={supplier} className="input h-9 w-52 text-sm">
            <option value="">Όλοι οι προμηθευτές</option>
            {suppliers.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <input name="q" defaultValue={q} placeholder="Αναζήτηση καταλόγου…" className="input h-9 w-56 text-sm" />
          <button className="btn h-9">Φίλτρο</button>
        </form>
      </div>

      {shown.length === 0 ? (
        <div className="card muted text-sm">
          {filter === "active" ? "Κανένας κατάλογος σε εξέλιξη — όλα έχουν ολοκληρωθεί." : "Δεν βρέθηκαν κατάλογοι."}{" "}
          {filter !== "all" && (
            <Link href={link({ show: "all" })} className="underline">
              Εμφάνιση όλων
            </Link>
          )}
        </div>
      ) : (
        <ul className="space-y-3">
          {shown.map(({ s, p, stage }) => {
            const step = nextStep(s, p, stage);
            const badge = STAGE_BADGE[stage];
            const newTotal = p.sent + p.ready + p.inProgress + p.notStarted;
            return (
              <li key={s.id} className="card group flex flex-col gap-3 p-4 transition hover:shadow-md md:flex-row md:items-center md:gap-6">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <Link href={`/scans/${s.id}`} className="truncate font-semibold hover:underline">
                      {s.fileName.replace(/\.pdf$/i, "")}
                    </Link>
                    <span className="muted text-xs">
                      {s.supplierName} · <span title={formatDate(s.updatedAt)}>{relative(s.updatedAt)}</span>
                    </span>
                  </div>
                  <div className="mt-2.5">
                    <ProgressBar p={p} />
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                    {SEGMENTS.map((seg) =>
                      p[seg.key] > 0 ? (
                        <span key={seg.key} className="flex items-center gap-1.5">
                          <span className={`size-2 rounded-full ${seg.cls}`} />
                          <b className="tabular-nums">{p[seg.key]}</b> <span className="muted">{seg.label}</span>
                        </span>
                      ) : null,
                    )}
                    {newTotal > 0 && <span className="muted">από {newTotal} νέα</span>}
                    {p.later > 0 && <span className="muted">· {p.later} για αργότερα / αγνοήθηκαν</span>}
                    {p.exists > 0 && <span className="muted">· {p.exists} υπάρχουν ήδη στο e-shop</span>}
                    {s.counts.possibleDuplicate > 0 && <span className="text-amber-700">· {s.counts.possibleDuplicate} πιθανά διπλά</span>}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-3 md:w-56 md:justify-end">
                  {badge && <span className={`text-sm font-medium ${badge.cls}`}>{badge.text}</span>}
                  <Link href={step.href} className={step.primary ? "btn-primary" : "btn"}>
                    {step.label} →
                  </Link>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

export default function ScansPage({ searchParams }: PageProps<"/scans">) {
  return (
    <>
      <PageTitle
        title="Κατάλογοι PDF"
        subtitle="Από κάθε κατάλογο: νέοι κωδικοί → επεξεργασία → έτοιμα → αποστολή στο e-shop. Σύρε ένα PDF πάνω στη σελίδα για νέο κατάλογο."
        actions={<NewScanButton />}
      />
      <Suspense fallback={<Skeleton lines={4} />}>
        <ScanList searchParams={searchParams} />
      </Suspense>
    </>
  );
}
