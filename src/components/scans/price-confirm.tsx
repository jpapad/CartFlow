"use client";

import { useState } from "react";
import { applyPriceChangeAction, refreshAfterPricesAction } from "@/app/actions/scans";
import { Badge, Notice } from "@/components/ui";
import { formatEur, formatPct } from "@/lib/pricing";
import type { ResultRow } from "@/lib/scans/results";

type Outcome = { ok: true } | { ok: false; error: string };

const BIG_CHANGE_PCT = 30;

/**
 * Confirmation screen for price changes on EXISTING products: shows every old → new price
 * with the difference, then applies them one by one (each one logged and undoable).
 */
export function PriceConfirm({ scanId, rows, onClose }: { scanId: string; rows: ResultRow[]; onClose: (applied: number) => void }) {
  const [skip, setSkip] = useState<Set<number>>(new Set());
  const [agree, setAgree] = useState(false);
  const [running, setRunning] = useState(false);
  const [outcomes, setOutcomes] = useState<Map<number, Outcome>>(new Map());
  const [finished, setFinished] = useState(false);

  const todo = rows.filter((r) => !skip.has(r.id));
  const big = todo.filter((r) => Math.abs(r.diffPct ?? 0) >= BIG_CHANGE_PCT).length;
  const withSpecial = todo.filter((r) => r.priceTarget?.specialGross != null).length;
  const applied = [...outcomes.values()].filter((o) => o.ok).length;

  const apply = async () => {
    setRunning(true);
    for (const r of todo) {
      const t = r.priceTarget!;
      const res = await applyPriceChangeAction(scanId, r.id, r.final!, t.net!);
      const o: Outcome = !res.ok
        ? { ok: false, error: res.error }
        : res.data.status === "applied"
          ? { ok: true }
          : { ok: false, error: res.data.error ?? "Αποτυχία" };
      setOutcomes((m) => new Map(m).set(r.id, o));
    }
    await refreshAfterPricesAction();
    setRunning(false);
    setFinished(true);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 backdrop-blur-sm md:p-10" role="dialog" aria-modal="true">
      <div className="card w-full max-w-4xl space-y-4">
        <div>
          <h2 className="text-lg font-semibold">Επιβεβαίωση αλλαγής τιμών</h2>
          <p className="muted text-sm">
            Αλλάζει <b>μόνο η τιμή</b> των παρακάτω υπαρχόντων προϊόντων στο e-shop. Τίποτα άλλο δεν αγγίζεται, και κάθε αλλαγή
            αναιρείται με ένα κλικ.
          </p>
        </div>

        <div className="max-h-[50vh] overflow-auto rounded-xl border border-[var(--border)]">
          <table className="table">
            <thead>
              <tr>
                <th className="w-8"></th>
                <th>Κωδικός / προϊόν</th>
                <th className="text-right">Τώρα</th>
                <th className="text-right">Νέα</th>
                <th className="text-right">Διαφορά</th>
                <th>Αποτέλεσμα</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const t = r.priceTarget!;
                const o = outcomes.get(r.id);
                const off = skip.has(r.id);
                const tone = (r.diff ?? 0) > 0 ? "text-emerald-600" : "text-red-600";
                return (
                  <tr key={r.id} className={off ? "opacity-40" : ""}>
                    <td>
                      <input
                        type="checkbox"
                        checked={!off}
                        disabled={running || finished}
                        onChange={() =>
                          setSkip((s) => {
                            const n = new Set(s);
                            if (n.has(r.id)) n.delete(r.id);
                            else n.add(r.id);
                            return n;
                          })
                        }
                      />
                    </td>
                    <td>
                      <div className="font-mono text-xs font-medium">{r.code}</div>
                      <div className="muted max-w-80 truncate text-xs">{t.name}</div>
                      {t.specialGross != null && (
                        <div className="mt-0.5">
                          <Badge tone="warn">έχει προσφορά {formatEur(t.specialGross)} — δεν αλλάζει</Badge>
                        </div>
                      )}
                    </td>
                    <td className="text-right whitespace-nowrap tabular-nums">{formatEur(t.gross)}</td>
                    <td className="text-right font-semibold whitespace-nowrap tabular-nums">{formatEur(r.final)}</td>
                    <td className={`text-right whitespace-nowrap tabular-nums ${tone}`}>
                      {formatPct(r.diffPct)}
                      {Math.abs(r.diffPct ?? 0) >= BIG_CHANGE_PCT && <span title="Μεγάλη αλλαγή"> ⚠</span>}
                      <div className="text-[11px]">
                        {(r.diff ?? 0) > 0 ? "+" : ""}
                        {formatEur(r.diff)}
                      </div>
                    </td>
                    <td className="text-xs">
                      {!o ? (
                        running && !off ? <span className="muted">…</span> : null
                      ) : o.ok ? (
                        <span className="text-emerald-600">✓ έγινε</span>
                      ) : (
                        <span className="text-red-600">✕ {o.error}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {big > 0 && !finished && (
          <Notice tone="warn">
            {big} {big === 1 ? "αλλαγή είναι" : "αλλαγές είναι"} πάνω από {BIG_CHANGE_PCT}% — έλεγξε ότι η τιμή του καταλόγου διαβάστηκε σωστά.
          </Notice>
        )}
        {withSpecial > 0 && !finished && (
          <Notice tone="info">Σε {withSpecial} προϊόντα υπάρχει ενεργή προσφορά: αλλάζει η κανονική τιμή, η προσφορά μένει όπως είναι.</Notice>
        )}

        {finished ? (
          <div className="flex items-center gap-3">
            <span className="text-sm">
              Ολοκληρώθηκε: <b>{applied}</b> από {todo.length} αλλαγές.
            </span>
            <button className="btn-primary ml-auto" onClick={() => onClose(applied)}>
              Κλείσιμο
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={agree} disabled={running} onChange={(e) => setAgree(e.target.checked)} />
              Έλεγξα τις τιμές και θέλω να αλλάξουν στο e-shop
            </label>
            <div className="ml-auto flex gap-2">
              <button className="btn" disabled={running} onClick={() => onClose(0)}>
                Ακύρωση
              </button>
              <button className="btn-primary" disabled={!agree || running || todo.length === 0} onClick={apply}>
                {running ? `Εφαρμογή… ${outcomes.size}/${todo.length}` : `Αλλαγή ${todo.length} ${todo.length === 1 ? "τιμής" : "τιμών"}`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
