"use client";

import { useEffect, useRef, useState } from "react";
import { autoDetectAction, extractedPagesAction, extractPagesAction } from "@/app/actions/scans";
import { IconCheck } from "@/components/icons";
import { Notice } from "@/components/ui";

const CHUNK = 10;

type Phase = { step: "extract" | "detect"; done: number; total: number } | null;

/**
 * Reads the catalogue automatically: extracts the missing pages (in chunks, with progress),
 * then detects codes with the supplier pattern and checks them against OpenCart.
 * Starts by itself when something is missing; can be re-run with the button.
 */
export function AutoProcess({
  scanId,
  pageCount,
  extractedCount,
  needsRun,
  summary,
}: {
  scanId: string;
  pageCount: number;
  extractedCount: number;
  needsRun: boolean;
  summary: { total: number; new: number; exists: number; uncertain: number; lastCheckedAt: string | null };
}) {
  const [phase, setPhase] = useState<Phase>(null);
  const [error, setError] = useState<string | null>(null);
  const [warn, setWarn] = useState<string | null>(null);
  const started = useRef(false);

  const run = async (redetectOnly = false) => {
    setError(null);
    setWarn(null);
    try {
      if (!redetectOnly) {
        const have = await extractedPagesAction(scanId);
        if (!have.ok) throw new Error(have.error);
        const done = new Set(have.data);
        const missing = Array.from({ length: pageCount }, (_, i) => i + 1).filter((p) => !done.has(p));
        let n = pageCount - missing.length;
        setPhase({ step: "extract", done: n, total: pageCount });
        // contiguous chunks of missing pages
        for (let i = 0; i < missing.length; ) {
          const from = missing[i];
          let to = from;
          while (i + 1 < missing.length && missing[i + 1] === to + 1 && to - from + 1 < CHUNK) to = missing[++i];
          i++;
          const r = await extractPagesAction(scanId, from, to);
          if (!r.ok) throw new Error(`Σελίδες ${from}–${to}: ${r.error}`);
          n += to - from + 1;
          setPhase({ step: "extract", done: n, total: pageCount });
        }
      }
      setPhase({ step: "detect", done: 0, total: 1 });
      const d = await autoDetectAction(scanId);
      if (!d.ok) throw new Error(d.error);
      if (d.data.checkError) setWarn(`Ο έλεγχος στο e-shop απέτυχε: ${d.data.checkError}`);
      else if (d.data.generic)
        setWarn("Ο προμηθευτής δεν έχει δικό του μοτίβο κωδικών — χρησιμοποιήθηκε γενικό. Αν βγαίνουν λάθος κωδικοί, ρύθμισέ το στις «Ρυθμίσεις ανάγνωσης».");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPhase(null);
    }
  };

  useEffect(() => {
    if (!needsRun || started.current) return;
    // deferred: avoids setState during the effect itself (and StrictMode's double invoke)
    const t = setTimeout(() => {
      started.current = true;
      void run();
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsRun]);

  const pct = phase ? (phase.step === "extract" ? (phase.done / Math.max(1, phase.total)) * 85 : 92) : 100;
  const busy = phase !== null;

  return (
    <section className="card space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <span
          className={`grid size-9 place-items-center rounded-full ${busy ? "bg-primary-soft text-primary" : "bg-emerald-500 text-white"}`}
        >
          {busy ? <span className="size-3 animate-ping rounded-full bg-current" /> : <IconCheck width={18} height={18} strokeWidth={2.6} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="font-semibold">
            {phase?.step === "extract"
              ? `Ανάγνωση PDF… σελίδα ${phase.done} από ${phase.total}`
              : phase?.step === "detect"
                ? "Εντοπισμός κωδικών και έλεγχος στο e-shop…"
                : summary.total
                  ? `Βρέθηκαν ${summary.total} κωδικοί`
                  : extractedCount < pageCount
                    ? "Ο κατάλογος δεν έχει διαβαστεί"
                    : "Δεν βρέθηκαν κωδικοί"}
          </div>
          {!busy && summary.total > 0 && (
            <div className="muted text-sm">
              <b className="text-emerald-600">{summary.new}</b> νέα · <b>{summary.exists}</b> υπάρχουν στο e-shop
              {summary.uncertain > 0 && (
                <>
                  {" "}
                  · <b className="text-amber-600">{summary.uncertain}</b> αβέβαια
                </>
              )}
            </div>
          )}
        </div>
        {!busy && (
          <div className="flex gap-2">
            {extractedCount < pageCount && (
              <button className="btn-primary" onClick={() => run()}>
                Ανάγνωση καταλόγου
              </button>
            )}
            {extractedCount >= pageCount && (
              <button className="btn" onClick={() => run(true)} title="Ξανά εντοπισμός κωδικών και έλεγχος στο e-shop">
                Νέος έλεγχος
              </button>
            )}
          </div>
        )}
      </div>
      {busy && (
        <div className="h-2 overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.08]">
          <div className="h-full rounded-full bg-primary transition-all duration-500" style={{ width: `${pct}%` }} />
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {warn && <Notice tone="warn">{warn}</Notice>}
    </section>
  );
}
