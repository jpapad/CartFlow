"use client";

import { useEffect, useState, useTransition } from "react";
import { applyDetectionAction, previewDetectionAction, savePatternToSupplierAction } from "@/app/actions/scans";
import { Badge, Notice } from "@/components/ui";

type Preview = Extract<Awaited<ReturnType<typeof previewDetectionAction>>, { ok: true }>["data"];

export function DetectPanel({
  scanId,
  initialPattern,
  supplierPattern,
  genericPattern,
  extractedCount,
}: {
  scanId: string;
  initialPattern: string;
  supplierPattern: string;
  genericPattern: string;
  extractedCount: number;
}) {
  const [pattern, setPattern] = useState(initialPattern || supplierPattern);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "warn" | "error"; text: string } | null>(null);
  const [pending, start] = useTransition();

  // Live preview (debounced) whenever the pattern or the extracted pages change.
  useEffect(() => {
    if (extractedCount === 0) return;
    const t = setTimeout(async () => {
      const r = await previewDetectionAction(scanId, pattern);
      if (r.ok) setPreview(r.data);
    }, 350);
    return () => clearTimeout(t);
  }, [pattern, scanId, extractedCount]);

  const apply = () =>
    start(async () => {
      setMessage(null);
      const r = await applyDetectionAction(scanId, pattern);
      if (!r.ok) return setMessage({ tone: "error", text: r.error });
      const { merge, check, checkError } = r.data;
      const m = `Πίνακας: +${merge.added} νέες γραμμές, ${merge.updated} ενημερώθηκαν, ${merge.removed} αφαιρέθηκαν.`;
      if (checkError) setMessage({ tone: "warn", text: `${m} Ο έλεγχος στο OpenCart απέτυχε: ${checkError}` });
      else if (check)
        setMessage({
          tone: "ok",
          text: `${m} OpenCart: ${check.new} νέοι, ${check.exists} υπάρχουν, ${check.possibleDuplicate} πιθανά διπλότυπα.`,
        });
    });

  const saveToSupplier = () =>
    start(async () => {
      const r = await savePatternToSupplierAction(scanId, pattern);
      setMessage(r.ok ? { tone: "ok", text: "Το μοτίβο αποθηκεύτηκε στο προφίλ του προμηθευτή." } : { tone: "error", text: r.error });
    });

  return (
    <section className="card space-y-3">
      <h2 className="font-semibold">2 · Εντοπισμός κωδικών</h2>
      <div>
        <label className="label">Μοτίβο κωδικού (regular expression)</label>
        <input
          className="input font-mono"
          value={pattern}
          placeholder={`κενό = γενικό μοτίβο: ${genericPattern}`}
          onChange={(e) => setPattern(e.target.value)}
        />
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
          {pattern === "" && <Badge tone="warn">γενικό μοτίβο — μπορεί να πιάσει και άσχετα</Badge>}
          {pattern !== supplierPattern && (
            <button className="text-blue-600 underline disabled:opacity-50" disabled={pending} onClick={saveToSupplier}>
              Αποθήκευση αυτού του μοτίβου στο προφίλ του προμηθευτή
            </button>
          )}
          {supplierPattern && pattern !== supplierPattern && (
            <button className="text-blue-600 underline" onClick={() => setPattern(supplierPattern)}>
              Επαναφορά στο μοτίβο του προφίλ
            </button>
          )}
        </div>
      </div>

      {extractedCount === 0 ? (
        <p className="muted text-sm">Κάνε πρώτα εξαγωγή σελίδων (βήμα 1).</p>
      ) : preview ? (
        <div className="space-y-2">
          {preview.error ? (
            <Notice tone="error">{preview.error}</Notice>
          ) : (
            <p className="text-sm">
              Προεπισκόπηση: <b>{preview.count}</b> μοναδικοί κωδικοί σε {preview.pagesScanned} σαρωμένες σελίδες.
            </p>
          )}
          {preview.sample.length > 0 && (
            <div className="max-h-64 overflow-auto rounded-lg border border-black/10 dark:border-white/10">
              <table className="table">
                <thead>
                  <tr>
                    <th>Κωδικός</th>
                    <th>Σελ.</th>
                    <th>Τίτλος (αυτόματη πρόταση)</th>
                    <th>Τιμή</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.sample.map((s) => (
                    <tr key={s.code}>
                      <td className="font-mono whitespace-nowrap">{s.code}</td>
                      <td className="text-xs">{s.pages.join(",")}</td>
                      <td className="text-xs">{s.title || <span className="muted">—</span>}</td>
                      <td className="text-xs whitespace-nowrap">{s.price ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {preview.count > preview.sample.length && (
            <p className="muted text-xs">…και άλλοι {preview.count - preview.sample.length}.</p>
          )}
        </div>
      ) : (
        <p className="muted text-sm">Υπολογισμός…</p>
      )}

      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      <button className="btn-primary" disabled={pending || extractedCount === 0 || !!preview?.error} onClick={apply}>
        {pending ? "Καταχώρηση & έλεγχος…" : "Καταχώρηση στον πίνακα & έλεγχος στο OpenCart"}
      </button>
      <p className="muted text-xs">
        Ο εντοπισμός τρέχει σε όλες τις σαρωμένες σελίδες. Τίτλοι που έχεις διορθώσει και επιλογές δεν χάνονται όταν τον ξανατρέξεις.
      </p>
    </section>
  );
}
