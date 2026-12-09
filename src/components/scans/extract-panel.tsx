"use client";

import { useState } from "react";
import { extractPagesAction, finishExtractionAction, getPageTextAction } from "@/app/actions/scans";
import { Notice } from "@/components/ui";
import type { PageText } from "@/lib/pdf/types";

const CHUNK = 10;

export function compressRanges(nums: number[]): string {
  if (nums.length === 0) return "—";
  const out: string[] = [];
  let start = nums[0],
    prev = nums[0];
  for (const n of [...nums.slice(1), Infinity]) {
    if (n === prev + 1) {
      prev = n;
      continue;
    }
    out.push(start === prev ? `${start}` : `${start}–${prev}`);
    start = prev = n;
  }
  return out.join(", ");
}

export function ExtractPanel({ scanId, pageCount, extracted }: { scanId: string; pageCount: number; extracted: number[] }) {
  const [from, setFrom] = useState(1);
  const [to, setTo] = useState(pageCount);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewPage, setViewPage] = useState<number>(extracted[0] ?? 1);
  const [pageText, setPageText] = useState<PageText | null>(null);

  const validRange = from >= 1 && to <= pageCount && from <= to;

  const run = async () => {
    setError(null);
    const total = to - from + 1;
    setProgress({ done: 0, total });
    for (let p = from; p <= to; p += CHUNK) {
      const end = Math.min(to, p + CHUNK - 1);
      const r = await extractPagesAction(scanId, p, end);
      if (!r.ok) {
        setError(`Σελίδες ${p}–${end}: ${r.error}`);
        break;
      }
      setProgress({ done: end - from + 1, total });
    }
    await finishExtractionAction();
    setProgress(null);
  };

  const showText = async () => {
    const r = await getPageTextAction(scanId, viewPage);
    if (r.ok) setPageText(r.data);
    else setError(r.error);
  };

  return (
    <section className="card space-y-3">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-semibold">1 · Εξαγωγή κειμένου από σελίδες</h2>
        <span className="muted text-sm">
          Σαρωμένες: {compressRanges(extracted)} ({extracted.length}/{pageCount})
        </span>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label>
          <span className="label">Από σελίδα</span>
          <input type="number" min={1} max={pageCount} className="input w-28" value={from} onChange={(e) => setFrom(Number(e.target.value))} />
        </label>
        <label>
          <span className="label">Έως σελίδα</span>
          <input type="number" min={1} max={pageCount} className="input w-28" value={to} onChange={(e) => setTo(Number(e.target.value))} />
        </label>
        <button className="btn-primary" disabled={!validRange || progress !== null} onClick={run}>
          {progress ? `Εξαγωγή ${progress.done}/${progress.total}…` : "Εξαγωγή σελίδων"}
        </button>
      </div>
      {progress && (
        <div className="h-2 overflow-hidden rounded bg-black/10 dark:bg-white/10">
          <div className="h-full bg-blue-600 transition-all" style={{ width: `${(progress.done / progress.total) * 100}%` }} />
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}

      {extracted.length > 0 && (
        <details className="text-sm" onToggle={(e) => (e.currentTarget.open && !pageText ? showText() : undefined)}>
          <summary className="muted cursor-pointer">Προβολή εξαγόμενου κειμένου σελίδας (για έλεγχο / ρύθμιση μοτίβου)</summary>
          <div className="mt-2 flex items-end gap-2">
            <select className="input w-32" value={viewPage} onChange={(e) => setViewPage(Number(e.target.value))}>
              {extracted.map((p) => (
                <option key={p} value={p}>
                  Σελίδα {p}
                </option>
              ))}
            </select>
            <button className="btn" onClick={showText}>
              Εμφάνιση
            </button>
          </div>
          {pageText && (
            <pre className="mt-2 max-h-80 overflow-auto rounded-lg bg-black/5 p-3 font-mono text-xs whitespace-pre-wrap dark:bg-white/5">
              {pageText.segments.map((s) => s.t).join("\n") || "(καθόλου κείμενο — μήπως είναι σκαναρισμένη εικόνα;)"}
            </pre>
          )}
        </details>
      )}
    </section>
  );
}
