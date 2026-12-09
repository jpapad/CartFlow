"use client";

import { useState, useTransition } from "react";
import { checkSkusAction } from "@/app/actions/opencart";
import { Badge, Notice } from "@/components/ui";
import type { CheckSkusResult } from "@/lib/opencart/types";

export function parseCodes(text: string): string[] {
  return [...new Set(text.split(/[\n,;\t]+/).map((s) => s.trim()).filter(Boolean))];
}

export function SkuChecker() {
  const [text, setText] = useState("");
  const [result, setResult] = useState<CheckSkusResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const codes = parseCodes(text);

  const submit = () =>
    start(async () => {
      setError(null);
      const r = await checkSkusAction(codes);
      if (r.ok) setResult(r.data);
      else {
        setResult(null);
        setError(`[${r.code ?? "error"}] ${r.error}`);
      }
    });

  const existing = result?.results.filter((r) => r.exists).length ?? 0;

  return (
    <div className="space-y-3">
      <textarea
        className="input min-h-28 font-mono"
        placeholder={"ABC-123\nXYZ-456"}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="flex items-center gap-3">
        <button className="btn-primary" disabled={pending || codes.length === 0} onClick={submit}>
          {pending ? "Έλεγχος…" : `Έλεγχος ${codes.length} κωδικών`}
        </button>
        {result && (
          <span className="text-sm">
            <Badge tone="error">{existing} υπάρχουν</Badge>{" "}
            <Badge tone="ok">{result.results.length - existing} νέοι</Badge>
          </span>
        )}
      </div>
      {error && <Notice tone="error">{error}</Notice>}

      {result && result.loose_matches.length > 0 && (
        <Notice tone="warn" title="Πιθανά διπλότυπα (ταίριαξαν χωρίς διάκριση τόνων/πεζών-κεφαλαίων)">
          <ul className="mt-1 list-disc pl-5">
            {result.loose_matches.map((m) => (
              <li key={m.product_id}>
                #{m.product_id} · model <code>{m.model}</code> · sku <code>{m.sku || "—"}</code> · {m.name}
              </li>
            ))}
          </ul>
        </Notice>
      )}

      {result && (
        <div className="max-h-[28rem] overflow-auto">
          <table className="table">
            <thead>
              <tr>
                <th>Κωδικός</th>
                <th>Κατάσταση</th>
                <th>Υπάρχον προϊόν</th>
              </tr>
            </thead>
            <tbody>
              {result.results.map((r) => (
                <tr key={r.code}>
                  <td className="font-mono">{r.code}</td>
                  <td>{r.exists ? <Badge tone="error">υπάρχει — κλειδωμένο</Badge> : <Badge tone="ok">νέο</Badge>}</td>
                  <td>
                    {r.matches.map((m) => (
                      <div key={m.product_id} className="text-xs">
                        #{m.product_id} · {m.name ?? "(χωρίς όνομα)"} · ταίριαξε σε <b>{m.matched_on}</b> ·{" "}
                        {m.status ? "ενεργό" : "ανενεργό"}
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
