"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { activateItemsAction, deactivateItemsAction, fixTaxAction, setQuantitiesAction, undoActivationAction, undoQuantityAction, undoTaxFixAction } from "@/app/actions/work";
import { Badge, Notice } from "@/components/ui";
import type { QueueRow } from "@/lib/work/repository";
import { BulkDialog, type StepResult } from "./bulk-dialog";

type Log = { code: string; ok: boolean; text: string };
type Dialog = { kind: "activate"; rows: QueueRow[] } | { kind: "tax"; rows: QueueRow[] } | { kind: "deactivate"; rows: QueueRow[] } | { kind: "quantity"; rows: QueueRow[]; to: number };

/**
 * Per catalogue: products CartFlow already created. Enable them and set their stock quantity in
 * bulk — only these products, only the status / quantity column — each change with undo.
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
  const [qty, setQty] = useState(10);
  const [dialog, setDialog] = useState<Dialog | null>(null);

  if (sent.length === 0) return null;

  const activeOpen = showActive || inactive.length === 0;
  const visible = activeOpen ? sent : inactive;
  const chosen = visible.filter((r) => picked.has(r.itemId));
  const allOn = visible.length > 0 && chosen.length === visible.length;
  const zeroQty = sent.filter((r) => (r.ocQuantity ?? 0) <= 0).length;
  const taxRows = sent.filter((r) => r.taxFix);

  const toggle = (id: number) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const undo = async (r: QueueRow, what: "status" | "quantity" | "tax") => {
    const id = what === "status" ? r.activationUndoId : what === "quantity" ? r.quantityUndoId : r.taxFixUndoId;
    if (!id) return;
    const q =
      what === "status"
        ? `το ${r.code} θα γίνει ξανά ${r.ocActive ? "ανενεργό" : "ενεργό"} στο e-shop`
        : what === "quantity"
          ? `η ποσότητα του ${r.code} θα επιστρέψει στην προηγούμενη`
          : `το ${r.code} θα πάρει ξανά την παλιά τιμή (χωρίς ΦΠΑ) και τη φορολογική κλάση`;
    if (!confirm(`Αναίρεση: ${q};`)) return;
    setBusy(true);
    const res = what === "status" ? await undoActivationAction(id) : what === "quantity" ? await undoQuantityAction(id) : await undoTaxFixAction(id);
    setLog([
      !res.ok
        ? { code: r.code, ok: false, text: res.error }
        : {
            code: r.code,
            ok: res.data.ok,
            text: res.data.ok ? (what === "tax" ? "Επέστρεψε η παλιά τιμή και κλάση" : what === "status" ? (r.ocActive ? "Έγινε ξανά ανενεργό" : "Έγινε ξανά ενεργό") : (res.data.message ?? "Αναιρέθηκε")) : (res.data.message ?? "Απέτυχε"),
          },
    ]);
    setBusy(false);
    router.refresh();
  };

  const runActivate = async (itemId: number): Promise<StepResult> => {
    const res = await activateItemsAction([itemId]);
    if (!res.ok) return { ok: false, text: res.error, fatal: true };
    const o = res.data[0];
    return { ok: !!o?.ok, text: o?.message ?? (o?.ok ? "Ενεργοποιήθηκε" : "Απέτυχε"), fatal: o?.fatal };
  };
  const runDeactivate = async (itemId: number): Promise<StepResult> => {
    const res = await deactivateItemsAction([itemId]);
    if (!res.ok) return { ok: false, text: res.error, fatal: true };
    const o = res.data[0];
    return { ok: !!o?.ok, text: o?.message ?? (o?.ok ? "Απενεργοποιήθηκε" : "Απέτυχε"), fatal: o?.fatal };
  };
  const runTax = async (itemId: number): Promise<StepResult> => {
    const res = await fixTaxAction([itemId]);
    if (!res.ok) return { ok: false, text: res.error, fatal: true };
    const o = res.data[0];
    return { ok: !!o?.ok, text: o?.message ?? (o?.ok ? "Διορθώθηκε" : "Απέτυχε"), fatal: o?.fatal };
  };
  const runQuantity = (to: number) => async (itemId: number): Promise<StepResult> => {
    const res = await setQuantitiesAction([itemId], to);
    if (!res.ok) return { ok: false, text: res.error, fatal: true };
    const o = res.data[0];
    return { ok: !!o?.ok, text: o?.message ?? (o?.ok ? "OK" : "Απέτυχε"), fatal: o?.fatal };
  };

  const row = (r: QueueRow) => (
    <li key={r.itemId} className="flex items-center gap-3 px-5 py-2">
      <input
        type="checkbox"
        aria-label={`Επιλογή ${r.code}`}
        checked={picked.has(r.itemId)}
        onChange={() => toggle(r.itemId)}
        disabled={busy}
      />
      <span className="w-32 shrink-0 truncate font-mono text-sm font-medium">{r.code}</span>
      <Link href={`/work/${r.itemId}`} className="min-w-0 flex-1 truncate text-sm hover:underline">
        {r.name || r.title || <span className="muted">—</span>}
      </Link>
      <span className="muted shrink-0 text-xs tabular-nums">#{r.ocProductId}</span>
      <span
        className={`shrink-0 text-xs tabular-nums ${(r.ocQuantity ?? 0) <= 0 ? "font-semibold text-red-600" : "muted"}`}
        title={(r.ocQuantity ?? 0) <= 0 ? "Με ποσότητα 0 το e-shop το δείχνει «Εκτός αποθέματος»" : undefined}
      >
        ποσ. {r.ocQuantity ?? "?"}
      </span>
      {r.taxFix && (
        <span className="shrink-0 text-xs font-semibold text-red-600" title="Στάλθηκε με φορολογική κλάση: η τιμή είναι χωρίς ΦΠΑ">
          {eur(r.taxFix.fromPrice)} χωρίς ΦΠΑ
        </span>
      )}
      {r.taxFixUndoId && (
        <button className="btn h-8 text-xs" disabled={busy} onClick={() => undo(r, "tax")} title="Αναίρεση διόρθωσης ΦΠΑ">
          ↺ ΦΠΑ
        </button>
      )}
      {r.quantityUndoId && (
        <button className="btn h-8 text-xs" disabled={busy} onClick={() => undo(r, "quantity")} title="Αναίρεση αλλαγής ποσότητας">
          ↺ ποσ.
        </button>
      )}
      {r.ocActive ? (
        <Badge tone="ok" dot>
          ενεργό
        </Badge>
      ) : (
        <Badge dot>ανενεργό</Badge>
      )}
      {r.activationUndoId && (
        <button
          className="btn h-8 text-xs"
          disabled={busy}
          onClick={() => undo(r, "status")}
          title={r.ocActive ? "Αναίρεση ενεργοποίησης" : "Αναίρεση απενεργοποίησης"}
        >
          Αναίρεση
        </button>
      )}
    </li>
  );

  return (
    <div className="border-t border-line">
      <div className="flex flex-wrap items-center gap-3 px-5 py-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">
            Στάλθηκαν – ανενεργά ({inactive.length})
            {zeroQty > 0 && <span className="ml-2 text-xs font-normal text-red-600">{zeroQty} με ποσότητα 0</span>}
          </div>
          <div className="muted text-xs">
            Τα νέα προϊόντα μπαίνουν ανενεργά. Τσέκαρε όσα έλεγξες στο e-shop και ενεργοποίησέ τα ή άλλαξε την ποσότητά τους από εδώ.
            Για απενεργοποίηση άνοιξε τα «Ενεργά».
          </div>
        </div>
        <label className="flex items-center gap-1.5 text-sm">
          <input
            type="checkbox"
            checked={allOn}
            disabled={busy || visible.length === 0}
            onChange={() => setPicked(allOn ? new Set() : new Set(visible.map((r) => r.itemId)))}
          />
          Όλα
        </label>
        <button
          className="btn-primary"
          disabled={busy || chosen.length === 0}
          onClick={() => setDialog({ kind: "activate", rows: chosen })}
        >
          {`Ενεργοποίηση (${chosen.length})…`}
        </button>
        {activeOpen && (
          <button
            className="btn"
            disabled={busy || chosen.length === 0}
            onClick={() => setDialog({ kind: "deactivate", rows: chosen })}
          >
            {`Απενεργοποίηση (${chosen.length})…`}
          </button>
        )}
        <span className="flex items-center gap-1">
          <input
            className="input h-9 w-20"
            type="number"
            min={0}
            max={100000}
            aria-label="Νέα ποσότητα"
            value={qty}
            onChange={(e) => setQty(Math.max(0, Math.min(100000, Math.floor(Number(e.target.value) || 0))))}
          />
          <button
            className="btn h-9"
            disabled={busy || chosen.length === 0}
            onClick={() => setDialog({ kind: "quantity", rows: chosen, to: qty })}
          >
            {`Ποσότητα (${chosen.length})…`}
          </button>
        </span>
      </div>
      {dialog?.kind === "activate" && (
        <BulkDialog
          rows={dialog.rows}
          title={`Ενεργοποίηση ${dialog.rows.length} προϊόντων`}
          intro="Θα εμφανιστούν στους πελάτες. Αλλάζει μόνο η «Κατάσταση» (ανενεργό → ενεργό), μόνο σε προϊόντα που δημιούργησε το CartFlow. Υπάρχει αναίρεση."
          confirmLabel={`Ενεργοποίηση ${dialog.rows.length} προϊόντων`}
          runningLabel="Ενεργοποίηση"
          detail={() => "→ ενεργό (αν είναι ήδη, δεν αλλάζει)"}
          doneNote={(n) => `Τα ${n} είναι πλέον ενεργά — με «Αναίρεση» αν χρειαστεί.`}
          runOne={runActivate}
          onClose={() => {
            setDialog(null);
            setPicked(new Set());
          }}
        />
      )}
      {dialog?.kind === "tax" && (
        <BulkDialog
          rows={dialog.rows}
          title={`Διόρθωση τιμής ΦΠΑ σε ${dialog.rows.length} προϊόντα`}
          intro="Στάλθηκαν με φορολογική κλάση, οπότε η τιμή τους αποθηκεύτηκε χωρίς ΦΠΑ. Η διόρθωση βάζει την τελική τιμή (με ΦΠΑ) και «καμία» κλάση, όπως όλα τα προϊόντα του e-shop. Αλλάζουν μόνο τιμή και κλάση, μόνο σε προϊόντα του CartFlow, και μόνο αν στο e-shop είναι ακόμα όπως τα έστειλε. Δεν αλλάζει την κατάσταση (ενεργό/ανενεργό). Υπάρχει αναίρεση."
          confirmLabel={`Διόρθωση ${dialog.rows.length} τιμών`}
          runningLabel="Διόρθωση"
          detail={(r) => (r.taxFix ? `${eur(r.taxFix.fromPrice)} + κλάση → ${eur(r.taxFix.toPrice)} χωρίς κλάση` : "")}
          doneNote={(n) => `${n} προϊόντα έχουν πλέον την τελική τιμή με ΦΠΑ — με «↺ ΦΠΑ» αν χρειαστεί αναίρεση.`}
          runOne={runTax}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "deactivate" && (
        <BulkDialog
          rows={dialog.rows}
          title={`Απενεργοποίηση ${dialog.rows.length} προϊόντων`}
          intro="Θα κρυφτούν από τους πελάτες μέχρι να τα ενεργοποιήσεις ξανά. Αλλάζει μόνο η «Κατάσταση» (ενεργό → ανενεργό), μόνο σε προϊόντα που δημιούργησε το CartFlow. Υπάρχει αναίρεση."
          confirmLabel={`Απενεργοποίηση ${dialog.rows.length} προϊόντων`}
          runningLabel="Απενεργοποίηση"
          detail={() => "→ ανενεργό (αν είναι ήδη, δεν αλλάζει)"}
          doneNote={(n) => `Τα ${n} είναι πλέον ανενεργά. Διόρθωσέ τα στο admin και ενεργοποίησέ τα ξανά από εδώ.`}
          runOne={runDeactivate}
          onClose={() => {
            setDialog(null);
            setPicked(new Set());
          }}
        />
      )}
      {dialog?.kind === "quantity" && (
        <BulkDialog
          rows={dialog.rows}
          title={`Ποσότητα ${dialog.to} σε ${dialog.rows.length} προϊόντα`}
          intro="Αλλάζει μόνο η «Ποσότητα», μόνο σε προϊόντα που δημιούργησε το CartFlow, και μόνο αν στο e-shop είναι ακόμα αυτή που ξέρει το CartFlow (αν έγινε πώληση στο μεταξύ, δεν την πειράζει). Υπάρχει αναίρεση."
          confirmLabel={`Ορισμός ποσότητας ${dialog.to}`}
          runningLabel="Ποσότητα"
          detail={(r) => `ποσότητα ${r.ocQuantity ?? "?"} → ${dialog.to}`}
          doneNote={(n) => `${n} προϊόντα έχουν πλέον ποσότητα ${dialog.to} — με «↺ ποσ.» αν χρειαστεί αναίρεση.`}
          runOne={runQuantity(dialog.to)}
          onClose={() => {
            setDialog(null);
            setPicked(new Set());
          }}
        />
      )}
      {taxRows.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 border-t border-line bg-red-500/5 px-5 py-3">
          <div className="min-w-0 flex-1 text-sm">
            <b className="text-red-700">{taxRows.length} προϊόντα στάλθηκαν με τιμή χωρίς ΦΠΑ</b>
            <div className="muted text-xs">
              Είχαν φορολογική κλάση, ενώ τα προϊόντα του e-shop δεν έχουν. Η διόρθωση βάζει την τελική τιμή και «καμία» κλάση.
            </div>
          </div>
          <button className="btn-primary" disabled={busy} onClick={() => setDialog({ kind: "tax", rows: taxRows })}>
            {`Διόρθωση τιμών ΦΠΑ (${taxRows.length})…`}
          </button>
        </div>
      )}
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
      {inactive.length > 0 && <ul className="divide-y divide-line border-t border-line">{inactive.map(row)}</ul>}
      {active.length > 0 && inactive.length > 0 && (
        <div className="border-t border-line px-5 py-2">
          <button className="muted text-xs hover:underline" onClick={() => setShowActive((v) => !v)}>
            {activeOpen ? "▾" : "▸"} Ενεργά ({active.length})
          </button>
        </div>
      )}
      {active.length > 0 && activeOpen && (
        <>
          {inactive.length === 0 && (
            <div className="muted border-t border-line px-5 py-2 text-xs">Ενεργά ({active.length})</div>
          )}
          <ul className="divide-y divide-line border-t border-line">{active.map(row)}</ul>
        </>
      )}
    </div>
  );
}

const eur = (n: number) => `${n.toFixed(2).replace(".", ",")} €`;
