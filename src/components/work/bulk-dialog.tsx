"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { QueueRow } from "@/lib/work/repository";

type Phase = "review" | "running" | "done";
type RowState = { state: "wait" | "run" | "ok" | "fail" | "skip"; text?: string };

export type StepResult = { ok: boolean; text: string; fatal?: boolean };

/**
 * Bulk action on products CartFlow created (activation, quantity): list → confirm → one product
 * at a time with live progress → summary. Stops when the bridge refuses the action altogether.
 */
export function BulkDialog({
  rows: initialRows,
  title,
  intro,
  confirmLabel,
  runningLabel,
  doneNote,
  runOne,
  detail,
  onClose,
}: {
  rows: QueueRow[];
  title: string;
  intro: string;
  confirmLabel: string;
  runningLabel: string;
  doneNote: (ok: number) => string;
  runOne: (itemId: number) => Promise<StepResult>;
  /** what will change for this row, shown before the run (e.g. «ποσότητα 0 → 10») */
  detail?: (r: QueueRow) => string;
  onClose: () => void;
}) {
  const router = useRouter();
  // Frozen at opening: the page refreshes during the run and activated rows move to «Ενεργά».
  const [rows] = useState(initialRows);
  const [phase, setPhase] = useState<Phase>("review");
  const [result, setResult] = useState<Map<number, RowState>>(new Map());
  const stopRef = useRef(false);

  useEffect(() => {
    if (phase !== "running") return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [phase]);

  const set = (id: number, s: RowState) => setResult((m) => new Map(m).set(id, s));

  const run = async (list: QueueRow[]) => {
    stopRef.current = false;
    setPhase("running");
    setResult((old) => {
      const n = new Map(old);
      for (const r of list) n.set(r.itemId, { state: "wait" });
      return n;
    });
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      const rest = (why: string) => list.slice(i).forEach((x) => set(x.itemId, { state: "skip", text: why }));
      if (stopRef.current) {
        rest("Δεν έγινε (διακοπή)");
        break;
      }
      set(r.itemId, { state: "run" });
      const o = await runOne(r.itemId);
      set(r.itemId, { state: o.ok ? "ok" : "fail", text: o.text });
      // The bridge refuses the action altogether (old bridge, no permission, no connection) → no point going on.
      if (o.fatal) {
        list.slice(i + 1).forEach((x) => set(x.itemId, { state: "skip", text: "Δεν έγινε (σταμάτησε στο σφάλμα)" }));
        break;
      }
    }
    setPhase("done");
    router.refresh();
  };

  const states = [...result.values()];
  const count = (s: RowState["state"]) => states.filter((x) => x.state === s).length;
  const total = states.length;
  const finished = count("ok") + count("fail") + count("skip");
  const left = rows.filter((r) => result.get(r.itemId)?.state === "skip");

  const icon = (s?: RowState) =>
    s?.state === "ok" ? (
      <span className="text-emerald-600">✓</span>
    ) : s?.state === "fail" ? (
      <span className="text-red-600">✗</span>
    ) : s?.state === "run" ? (
      <span className="inline-block size-3 animate-spin rounded-full border-2 border-primary border-t-transparent" />
    ) : (
      <span className="muted">{s?.state === "skip" ? "–" : "·"}</span>
    );

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 backdrop-blur-sm md:p-10"
      role="dialog"
      aria-modal="true"
      aria-labelledby="act-title"
    >
      <div className="card w-full max-w-3xl space-y-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 id="act-title" className="text-lg font-semibold">
              {title}
            </h2>
            <p className="muted text-sm">
              {phase === "review"
                ? intro
                : phase === "running"
                  ? "Μην κλείσεις τη σελίδα μέχρι να τελειώσει."
                  : "Τέλος."}
            </p>
          </div>
          {phase !== "running" && (
            <button className="btn h-9" onClick={onClose} aria-label="Κλείσιμο">
              ✕
            </button>
          )}
        </div>

        {phase !== "review" && (
          <div>
            <div className="mb-1 flex justify-between text-sm">
              <span>
                {runningLabel} · <b>{finished}</b> / {total}
              </span>
              <span className="muted">
                ✓ {count("ok")} · ✗ {count("fail")}
                {count("skip") ? ` · – ${count("skip")}` : ""}
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
              <div
                className={`h-full transition-all ${count("fail") ? "bg-amber-500" : "bg-emerald-500"}`}
                style={{ width: `${total ? (finished / total) * 100 : 0}%` }}
              />
            </div>
          </div>
        )}

        <div className="max-h-[50vh] overflow-auto rounded-xl border border-line">
          <table className="table">
            <thead>
              <tr>
                <th className="w-8" />
                <th>Κωδικός / τίτλος</th>
                <th className="text-right">ID</th>
                <th>{phase === "review" ? (detail ? "Αλλαγή" : "") : "Αποτέλεσμα"}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const st = result.get(r.itemId);
                return (
                  <tr key={r.itemId}>
                    <td>{phase === "review" ? <span className="muted">·</span> : icon(st)}</td>
                    <td className="max-w-md">
                      <div className="font-mono text-xs">{r.code}</div>
                      <div className="truncate text-sm">{r.name || r.title}</div>
                    </td>
                    <td className="muted text-right text-xs tabular-nums">#{r.ocProductId}</td>
                    <td className="max-w-xs text-xs">
                      {phase === "review" && detail && <span className="muted">{detail(r)}</span>}
                      {phase !== "review" && (
                        <span className={st?.state === "fail" ? "text-red-600" : st?.state === "ok" ? "" : "muted"}>
                          {st?.state === "run" ? `${runningLabel}…` : st?.state === "wait" ? "Σε αναμονή" : st?.text}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {phase === "review" && (
            <>
              <button className="btn-primary" onClick={() => run(rows)}>
                {confirmLabel}
              </button>
              <button className="btn ml-auto" onClick={onClose}>
                Άκυρο
              </button>
            </>
          )}
          {phase === "running" && (
            <button className="btn" onClick={() => (stopRef.current = true)}>
              Διακοπή μετά το τρέχον
            </button>
          )}
          {phase === "done" && (
            <>
              {left.length > 0 && (
                <button className="btn" onClick={() => run(left)}>
                  Συνέχεια με τα υπόλοιπα ({left.length})
                </button>
              )}
              {count("ok") > 0 && (
                <span className="muted text-sm">
                  {doneNote(count("ok"))}
                </span>
              )}
              <button className="btn-primary ml-auto" onClick={onClose}>
                Κλείσιμο
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
