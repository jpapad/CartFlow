import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { IconArrowRight, IconCheck, IconUpload } from "@/components/icons";
import { Skeleton, formatDate } from "@/components/ui";
import { getToday, type Activity, type InboxEntry } from "@/lib/home/today";
import { ProgressBar } from "@/components/scans/scan-progress";
import { scanProgress } from "@/lib/scans/progress";
import { listScans } from "@/lib/scans/repository";
import { NewScanButton, ScanDropzone } from "@/components/scans/scan-dropzone";
import { listSuppliers } from "@/lib/suppliers/repository";

const DAYS = ["Κυριακή", "Δευτέρα", "Τρίτη", "Τετάρτη", "Πέμπτη", "Παρασκευή", "Σάββατο"];
const MONTHS = ["Ιανουαρίου", "Φεβρουαρίου", "Μαρτίου", "Απριλίου", "Μαΐου", "Ιουνίου", "Ιουλίου", "Αυγούστου", "Σεπτεμβρίου", "Οκτωβρίου", "Νοεμβρίου", "Δεκεμβρίου"];

const GLYPH: Record<InboxEntry["tone"], string> = {
  warn: "bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300",
  info: "bg-primary-soft text-primary-text",
  error: "bg-red-50 text-red-700 dark:bg-red-500/10 dark:text-red-300",
  ok: "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300",
};
const DOT: Record<Activity["tone"], string> = { ok: "bg-emerald-500", info: "bg-primary", warn: "bg-amber-500", error: "bg-red-500" };

/** Same day → time only; otherwise the usual dd/mm/yy HH:mm. */
function when(iso: string, today: Date) {
  const d = new Date(iso);
  if (d.toDateString() === today.toDateString()) return formatDate(iso).slice(-5);
  return formatDate(iso);
}

async function TodayView() {
  await connection();
  const t = getToday();
  const now = new Date();
  const prog = scanProgress();
  const catalogues = listScans()
    .map((s) => ({ s, p: prog.get(s.id) }))
    .filter((x): x is { s: (typeof x)["s"]; p: NonNullable<(typeof x)["p"]> } => !!x.p && x.p.ready + x.p.inProgress + x.p.notStarted > 0)
    .slice(0, 5);
  const needs = t.inbox.filter((i) => i.key !== "ready");
  const flowTotal = t.flow.sent + t.flow.ready + t.flow.working;
  const flow = [
    { label: "Στάλθηκαν", n: t.flow.sent, c: "bg-emerald-500" },
    { label: "Έτοιμα", n: t.flow.ready, c: "bg-primary" },
    { label: "Σε επεξεργασία", n: t.flow.working, c: "bg-line-strong" },
  ];

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <section className="min-w-0">
        <div className="text-sm font-medium muted">
          {DAYS[now.getDay()]} {now.getDate()} {MONTHS[now.getMonth()]}
        </div>
        <h1 className="display mt-1 text-[28px] leading-tight font-semibold tracking-tight md:text-[32px]">
          {needs.length === 0 ? "Δεν σε περιμένει τίποτα." : needs.length === 1 ? "1 πράγμα θέλει εσένα." : `${needs.length} πράγματα θέλουν εσένα.`}
          {t.queueOpen > 0 && <span className="muted"> Στην ουρά: {t.queueOpen} προϊόντα.</span>}
        </h1>

        <ul className="mt-6 space-y-2">
          {t.inbox.length === 0 && (
            <li className="card flex items-center gap-3 text-sm">
              <span className="grid size-9 place-items-center rounded-xl bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
                <IconCheck width={16} height={16} strokeWidth={3} />
              </span>
              Όλα εντάξει. Ανέβασε νέο κατάλογο όταν έρθει.
            </li>
          )}
          {t.inbox.map((i) => (
            <li key={i.key}>
              <Link href={i.href} className="group flex items-center gap-4 rounded-2xl border border-line bg-surface p-4 transition hover:border-line-strong">
                <span className={`grid size-10 shrink-0 place-items-center rounded-xl font-mono text-base font-bold ${GLYPH[i.tone]}`}>{i.glyph}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{i.title}</span>
                  <span className="mt-0.5 line-clamp-2 block text-sm muted">{i.sub}</span>
                </span>
                <span className="btn btn-primary hidden shrink-0 sm:inline-flex">
                  {i.cta}
                  <IconArrowRight width={15} height={15} />
                </span>
                <IconArrowRight className="shrink-0 muted sm:hidden" width={18} height={18} />
              </Link>
            </li>
          ))}
        </ul>

        <ScanDropzone suppliers={listSuppliers().map((x) => ({ id: x.profile.id, name: x.profile.name, hasPattern: x.profile.codePattern !== "" }))} />
        <NewScanButton className="mt-4 flex w-full items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-line p-6 text-sm muted transition hover:border-primary hover:text-primary-text">
          <IconUpload width={18} height={18} />
          Νέος κατάλογος PDF — κλικ ή σύρε το αρχείο εδώ
        </NewScanButton>
      </section>

      <aside className="space-y-4">
        <div className="card">
          <div className="flex items-baseline justify-between">
            <div className="text-sm font-semibold">Ροή προϊόντων</div>
            <div className="text-sm muted tabular-nums">{flowTotal} στην ουρά ή σταλμένα</div>
          </div>
          <div className="mt-4 flex h-2.5 overflow-hidden rounded-full bg-line">
            {flowTotal > 0 && flow.map((f) => f.n > 0 && <div key={f.label} className={f.c} style={{ width: `${(f.n / flowTotal) * 100}%` }} />)}
          </div>
          <ul className="mt-4 space-y-2 text-sm">
            {flow.map((f) => (
              <li key={f.label} className="flex items-center gap-2">
                <span className={`size-2 rounded-full ${f.c}`} />
                <span className="flex-1">{f.label}</span>
                <span className="font-mono font-semibold tabular-nums">{f.n}</span>
              </li>
            ))}
            <li className="flex items-center gap-2 border-t border-line pt-2">
              <span className="size-2 rounded-full bg-amber-500" />
              <span className="flex-1">Θέλουν εσένα</span>
              <span className="font-mono font-semibold tabular-nums">{t.flow.needsYou}</span>
            </li>
          </ul>
          <Link href="/work" className="btn mt-4 w-full">
            Άνοιγμα ουράς
          </Link>
        </div>

        {catalogues.length > 0 && (
          <div className="card">
            <div className="flex items-baseline justify-between">
              <div className="text-sm font-semibold">Κατάλογοι σε εξέλιξη</div>
              <Link href="/scans" className="text-xs muted underline decoration-dotted">
                όλοι
              </Link>
            </div>
            <ul className="mt-3 space-y-3">
              {catalogues.map(({ s, p }) => {
                const total = p.sent + p.ready + p.inProgress + p.notStarted;
                return (
                  <li key={s.id}>
                    <Link href={p.ready + p.inProgress > 0 ? `/work?scan=${s.id}` : `/scans/${s.id}`} className="group block">
                      <div className="flex items-baseline gap-2 text-sm">
                        <span className="min-w-0 flex-1 truncate font-medium group-hover:underline">{s.fileName.replace(/\.pdf$/i, "")}</span>
                        <span className="shrink-0 text-xs muted tabular-nums">
                          {p.sent}/{total}
                        </span>
                      </div>
                      <div className="mt-1.5">
                        <ProgressBar p={p} />
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        <div className="card">
          <div className="text-sm font-semibold">Σύνδεση</div>
          <div className="mt-3 flex items-center gap-2 text-sm">
            <span className={`size-2 rounded-full ${t.status.bridge ? "bg-emerald-500" : "bg-red-500"}`} />
            <span className="min-w-0 flex-1 truncate">{t.status.bridge ? t.status.host : "e-shop μη ρυθμισμένο"}</span>
          </div>
          <div className="mt-1 text-xs muted">
            {t.status.refAt ? `Δεδομένα αναφοράς: ${formatDate(t.status.refAt)}` : "Χωρίς δεδομένα αναφοράς"} ·{" "}
            <Link href="/settings" className="underline decoration-dotted">
              ρυθμίσεις
            </Link>
          </div>
        </div>

        <div className="card">
          <div className="text-sm font-semibold">Πρόσφατα</div>
          {t.activity.length === 0 ? (
            <p className="mt-3 text-sm muted">Τίποτα ακόμα.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {t.activity.map((a) => (
                <li key={a.key} className="flex gap-3 text-sm">
                  <span className={`mt-1.5 size-2 shrink-0 rounded-full ${DOT[a.tone]}`} />
                  <span className="min-w-0 flex-1 break-words">{a.text}</span>
                  <span className="shrink-0 font-mono text-xs muted">{when(a.at, now)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}

export default function Home() {
  return (
    <Suspense fallback={<Skeleton lines={6} />}>
      <TodayView />
    </Suspense>
  );
}
