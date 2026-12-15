import type { ScanProgress } from "@/lib/scans/progress";

/** Shared catalogue progress bar: sent / ready / in progress / not started. */
export const SEGMENTS = [
  { key: "sent", label: "στάλθηκαν", cls: "bg-emerald-500" },
  { key: "ready", label: "έτοιμα", cls: "bg-blue-500" },
  { key: "inProgress", label: "σε επεξεργασία", cls: "bg-amber-400" },
  { key: "notStarted", label: "δεν ξεκίνησαν", cls: "bg-zinc-300 dark:bg-zinc-600" },
] as const;

export function ProgressBar({ p }: { p: ScanProgress }) {
  const total = p.sent + p.ready + p.inProgress + p.notStarted;
  if (total === 0) return <div className="h-2 rounded-full bg-black/5 dark:bg-white/10" />;
  return (
    <div className="flex h-2 overflow-hidden rounded-full bg-black/5 dark:bg-white/10" role="img" aria-label="Πρόοδος καταλόγου">
      {SEGMENTS.map((s) =>
        p[s.key] > 0 ? <div key={s.key} className={s.cls} style={{ width: `${(p[s.key] / total) * 100}%` }} title={`${p[s.key]} ${s.label}`} /> : null,
      )}
    </div>
  );
}
