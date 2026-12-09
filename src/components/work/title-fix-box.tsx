"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { applyTitleFixesAction, previewTitleFixesAction } from "@/app/actions/work";
import { Notice } from "@/components/ui";
import type { TitleFix } from "@/lib/ai/titles";
import type { QueueRow } from "@/lib/work/repository";

/**
 * Per catalogue: titles of unsent products that break the shop convention
 * («Περιέλιξη PIAGGIO … - MTX»). Shows before → after, saves only what the user keeps checked.
 */
export function TitleFixBox({ rows }: { rows: QueueRow[] }) {
  const router = useRouter();
  const todo = rows.filter((r) => r.titleFix);
  const [fixes, setFixes] = useState<TitleFix[] | null>(null);
  const [keep, setKeep] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  if (todo.length === 0 && !fixes && !msg) return null;
  const codeOf = (id: number) => rows.find((r) => r.itemId === id)?.code ?? `#${id}`;

  const preview = async () => {
    setBusy(true);
    setMsg(null);
    const res = await previewTitleFixesAction(todo.map((r) => r.itemId));
    setBusy(false);
    if (!res.ok) return setMsg({ ok: false, text: res.error });
    const changed = res.data.filter((f) => f.after !== f.before);
    setFixes(changed);
    setKeep(new Set(changed.map((f) => f.id)));
  };

  const apply = async () => {
    if (!fixes) return;
    setBusy(true);
    const chosen = fixes.filter((f) => keep.has(f.id)).map((f) => ({ id: f.id, after: f.after }));
    const res = await applyTitleFixesAction(chosen);
    setBusy(false);
    setFixes(null);
    setMsg(res.ok ? { ok: true, text: `Διορθώθηκαν ${res.data} τίτλοι.` } : { ok: false, text: res.error });
    router.refresh();
  };

  return (
    <div className="border-b border-line">
      <div className="flex flex-wrap items-center gap-3 px-5 py-2.5">
        <div className="min-w-0 flex-1 text-sm">
          {todo.length > 0 ? (
            <>
              <b>{todo.length}</b> τίτλοι δεν ακολουθούν τη μορφή του e-shop{" "}
              <span className="muted">(π.χ. «Περιέλιξη PIAGGIO BEVERLY / X9 500 - MTX»)</span>
            </>
          ) : (
            <span className="muted">Όλοι οι τίτλοι ακολουθούν τη μορφή του e-shop.</span>
          )}
        </div>
        {todo.length > 0 && !fixes && (
          <button className="btn h-9 text-xs" disabled={busy} onClick={preview}>
            {busy ? "Ετοιμάζω…" : `Διόρθωση τίτλων (${todo.length})`}
          </button>
        )}
      </div>
      {msg && (
        <div className="px-5 pb-3">
          <Notice tone={msg.ok ? "ok" : "error"}>{msg.text}</Notice>
        </div>
      )}
      {fixes && (
        <div className="px-5 pb-3">
          {fixes.length === 0 ? (
            <Notice tone="info">Δεν χρειάζεται αλλαγή.</Notice>
          ) : (
            <>
              <p className="muted mb-2 text-xs">
                Αλλάζει μόνο ο τίτλος (και ο meta title όταν ήταν ίδιος) — οι λέξεις μένουν ίδιες, αλλάζουν μόνο πεζά/κεφαλαία, τόνοι
                και το « - » πριν τον προμηθευτή. Ξετσέκαρε όσα δεν θέλεις.
              </p>
              <ul className="max-h-96 divide-y divide-line overflow-y-auto rounded-lg border border-line">
                {fixes.map((f) => (
                  <li key={f.id} className="flex items-start gap-3 px-3 py-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      aria-label={`Διόρθωση ${codeOf(f.id)}`}
                      checked={keep.has(f.id)}
                      onChange={() =>
                        setKeep((s) => {
                          const n = new Set(s);
                          if (n.has(f.id)) n.delete(f.id);
                          else n.add(f.id);
                          return n;
                        })
                      }
                    />
                    <span className="w-28 shrink-0 font-mono text-xs">{codeOf(f.id)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="muted block line-through">{f.before}</span>
                      <span className="block font-medium">{f.after}</span>
                      {f.note && <span className="block text-xs text-amber-600">⚠ {f.note}</span>}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="mt-2 flex gap-2">
                <button className="btn-primary" disabled={busy || keep.size === 0} onClick={apply}>
                  {busy ? "Αποθήκευση…" : `Εφαρμογή (${keep.size})`}
                </button>
                <button className="btn" disabled={busy} onClick={() => setFixes(null)}>
                  Άκυρο
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
