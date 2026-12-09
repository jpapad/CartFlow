"use client";

import { useState, useTransition } from "react";
import { undoPriceChangeAction } from "@/app/actions/scans";
import { Badge, Notice, formatDate } from "@/components/ui";
import { formatEur, netToGross } from "@/lib/pricing";
import type { PriceChange } from "@/lib/prices/service";

const STATUS: Record<PriceChange["status"], { label: string; tone: "ok" | "warn" | "error" | "neutral" }> = {
  applied: { label: "εφαρμόστηκε", tone: "ok" },
  undone: { label: "αναιρέθηκε", tone: "neutral" },
  error: { label: "απέτυχε", tone: "error" },
  applying: { label: "σε εξέλιξη", tone: "warn" },
  undoing: { label: "αναίρεση…", tone: "warn" },
};

/** Log of price changes made from this catalogue, newest first, with undo. */
export function PriceHistory({ changes }: { changes: PriceChange[] }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  if (changes.length === 0) return null;
  const g = (net: number, c: PriceChange) => formatEur(netToGross(net, c.vatPct));

  return (
    <section className="card space-y-3">
      <h2 className="font-semibold">
        Αλλαγές τιμών από αυτόν τον κατάλογο <span className="muted font-normal">({changes.length})</span>
      </h2>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="overflow-auto rounded-xl border border-[var(--border)]">
        <table className="table">
          <thead>
            <tr>
              <th>Πότε</th>
              <th>Κωδικός / προϊόν</th>
              <th className="text-right">Από</th>
              <th className="text-right">Σε</th>
              <th>Κατάσταση</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {changes.map((c) => (
              <tr key={c.id}>
                <td className="text-xs whitespace-nowrap">{formatDate(c.createdAt)}</td>
                <td>
                  <div className="font-mono text-xs font-medium">{c.model}</div>
                  <div className="muted text-xs">
                    #{c.productId} {c.name}
                  </div>
                </td>
                <td className="text-right whitespace-nowrap tabular-nums">{g(c.oldPrice, c)}</td>
                <td className="text-right font-medium whitespace-nowrap tabular-nums">{g(c.newPrice, c)}</td>
                <td className="text-xs">
                  <Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge>
                  {c.error && <div className="mt-1 text-red-600">{c.error}</div>}
                </td>
                <td>
                  {c.status === "applied" && (
                    <button
                      className="btn py-1 text-xs"
                      disabled={pending}
                      onClick={() => {
                        if (!window.confirm(`Επαναφορά της τιμής του ${c.model} σε ${g(c.oldPrice, c)};`)) return;
                        start(async () => {
                          const r = await undoPriceChangeAction(c.id);
                          setError(r.ok ? (r.data.status === "undone" ? null : r.data.error) : r.error);
                        });
                      }}
                    >
                      Αναίρεση
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
