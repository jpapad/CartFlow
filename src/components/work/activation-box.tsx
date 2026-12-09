"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { activateItemsAction, undoActivationAction } from "@/app/actions/work";
import { Badge, Notice } from "@/components/ui";
import type { QueueRow } from "@/lib/work/repository";

type Log = { code: string; ok: boolean; text: string };

/**
 * Per catalogue: products CartFlow already created (they go in disabled).
 * Lets the user enable them in bulk — only these products, only the status field — with undo.
 */
export function ActivationBox({ rows }: { rows: QueueRow[] }) {
  const router = useRouter();
  const sent = rows.filter((r) => r.sendStatus === "sent" && r.ocProductId);
  const inactive = sent.filter((r) => !r.ocActive);
  const active = sent.filter((r) => r.ocActive);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<Log[]>([]);
  const [showActive, setShowActive] = useState(false);

  if (sent.length === 0) return null;

  const chosen = inactive.filter((r) => picked.has(r.itemId));
  const allOn = inactive.length > 0 && chosen.length === inactive.length;
  const codeOf = (id: number) => sent.find((r) => r.itemId === id)?.code ?? `#${id}`;

  const toggle = (id: number) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const activate = async () => {
    if (chosen.length === 0) return;
    if (
      !confirm(
        `Θα ενεργοποιηθούν ${chosen.length} προϊόντα στο e-shop (θα φαίνονται στους πελάτες).\n\n` +
          "Αλλάζει μόνο η «Κατάσταση» (0 → 1) και μόνο σε προϊόντα που δημιούργησε το CartFlow. Υπάρχει αναίρεση.\n\nΣυνέχεια;",
      )
    )
      return;
    setBusy(true);
    setLog([]);
    const res = await activateItemsAction(chosen.map((r) => r.itemId));
    if (!res.ok) setLog([{ code: "—", ok: false, text: res.error }]);
    else
      setLog(
        res.data.map((o) => ({ code: codeOf(o.itemId), ok: o.ok, text: o.message ?? (o.ok ? "Ενεργοποιήθηκε" : "Απέτυχε") })),
      );
    setPicked(new Set());
    setBusy(false);
    router.refresh();
  };

  const undo = async (r: QueueRow) => {
    if (!r.activationUndoId) return;
    if (!confirm(`Αναίρεση: το ${r.code} θα γίνει ξανά ανενεργό στο e-shop;`)) return;
    setBusy(true);
    const res = await undoActivationAction(r.activationUndoId);
    setLog([
      !res.ok
        ? { code: r.code, ok: false, text: res.error }
        : { code: r.code, ok: res.data.ok, text: res.data.ok ? "Έγινε ξανά ανενεργό" : (res.data.message ?? "Απέτυχε") },
    ]);
    setBusy(false);
    router.refresh();
  };

  const row = (r: QueueRow, kind: "inactive" | "active") => (
    <li key={r.itemId} className="flex items-center gap-3 px-5 py-2">
      {kind === "inactive" ? (
        <input
          type="checkbox"
          aria-label={`Επιλογή ${r.code}`}
          checked={picked.has(r.itemId)}
          onChange={() => toggle(r.itemId)}
          disabled={busy}
        />
      ) : (
        <span className="w-[13px]" />
      )}
      <span className="w-32 shrink-0 truncate font-mono text-sm font-medium">{r.code}</span>
      <Link href={`/work/${r.itemId}`} className="min-w-0 flex-1 truncate text-sm hover:underline">
        {r.title || <span className="muted">—</span>}
      </Link>
      <span className="muted shrink-0 text-xs tabular-nums">#{r.ocProductId}</span>
      {kind === "inactive" ? (
        <Badge dot>ανενεργό</Badge>
      ) : (
        <>
          <Badge tone="ok" dot>
            ενεργό
          </Badge>
          {r.activationUndoId && (
            <button className="btn h-8 text-xs" disabled={busy} onClick={() => undo(r)}>
              Αναίρεση
            </button>
          )}
        </>
      )}
    </li>
  );

  return (
    <div className="border-t border-line">
      <div className="flex flex-wrap items-center gap-3 px-5 py-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">Στάλθηκαν – ανενεργά ({inactive.length})</div>
          <div className="muted text-xs">
            Τα νέα προϊόντα μπαίνουν ανενεργά. Τσέκαρε όσα έλεγξες στο e-shop και ενεργοποίησέ τα από εδώ.
          </div>
        </div>
        {inactive.length > 0 && (
          <>
            <label className="flex items-center gap-1.5 text-sm">
              <input
                type="checkbox"
                checked={allOn}
                disabled={busy}
                onChange={() => setPicked(allOn ? new Set() : new Set(inactive.map((r) => r.itemId)))}
              />
              Όλα
            </label>
            <button className="btn-primary" disabled={busy || chosen.length === 0} onClick={activate}>
              {busy ? "Εκτέλεση…" : `Ενεργοποίηση (${chosen.length})`}
            </button>
          </>
        )}
      </div>
      {log.length > 0 && (
        <div className="px-5 pb-3">
          <Notice tone={log.every((l) => l.ok) ? "ok" : "warn"}>
            <ul className="space-y-0.5">
              {log.map((l, i) => (
                <li key={i}>
                  <span className="font-mono">{l.code}</span> — {l.ok ? "✓" : "✗"} {l.text}
                </li>
              ))}
            </ul>
          </Notice>
        </div>
      )}
      {inactive.length > 0 && <ul className="divide-y divide-line border-t border-line">{inactive.map((r) => row(r, "inactive"))}</ul>}
      {active.length > 0 && (
        <div className="border-t border-line px-5 py-2">
          <button className="muted text-xs hover:underline" onClick={() => setShowActive((v) => !v)}>
            {showActive ? "▾" : "▸"} Ενεργά ({active.length})
          </button>
        </div>
      )}
      {showActive && active.length > 0 && (
        <ul className="divide-y divide-line border-t border-line">{active.map((r) => row(r, "active"))}</ul>
      )}
    </div>
  );
}
