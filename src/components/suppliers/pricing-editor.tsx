"use client";

import { useState } from "react";
import { computePrice, formatEur as eur, ROUNDING_OPTIONS, type PricingRule, type Rounding } from "@/lib/pricing";

/** Supplier price rule with a live worked example. */
export function PricingEditor({ value, onChange }: { value: PricingRule; onChange: (v: PricingRule) => void }) {
  const [sample, setSample] = useState("10");
  const set = <K extends keyof PricingRule>(k: K, v: PricingRule[K]) => onChange({ ...value, [k]: v });
  const n = Number(sample.replace(",", "."));
  const ex = Number.isFinite(n) && n > 0 ? computePrice(n, value) : null;

  return (
    <fieldset className="rounded-xl border border-[var(--border)] p-4">
      <legend className="px-1 text-sm font-semibold">Τιμολόγηση</legend>
      <div className="grid gap-3 sm:grid-cols-4">
        <label className="sm:col-span-2">
          <span className="label">Η τιμή του καταλόγου είναι</span>
          <select className="input" value={value.priceType} onChange={(e) => set("priceType", e.target.value as PricingRule["priceType"])}>
            <option value="gross">Τελική τιμή με ΦΠΑ</option>
            <option value="net">Χωρίς ΦΠΑ (π.χ. τιμή αγοράς)</option>
          </select>
        </label>
        <label>
          <span className="label">Κέρδος / markup %</span>
          <input
            className="input"
            type="number"
            step="0.1"
            value={value.markupPct}
            onChange={(e) => set("markupPct", Number(e.target.value) || 0)}
          />
        </label>
        <label>
          <span className="label">ΦΠΑ %</span>
          <input className="input" type="number" step="1" value={value.vatPct} onChange={(e) => set("vatPct", Number(e.target.value) || 0)} />
        </label>
        <label className="sm:col-span-2">
          <span className="label">Στρογγυλοποίηση τελικής τιμής</span>
          <select className="input" value={value.rounding} onChange={(e) => set("rounding", e.target.value as Rounding)}>
            {Object.entries(ROUNDING_OPTIONS).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <div className="sm:col-span-2">
          <span className="label">Παράδειγμα</span>
          <div className="flex items-center gap-2 text-sm">
            <input className="input w-24" value={sample} onChange={(e) => setSample(e.target.value)} aria-label="Τιμή καταλόγου" />
            {ex ? (
              <span>
                → τελική <b>{eur(ex.gross)}</b> <span className="muted">(στο OpenCart χωρίς ΦΠΑ: {ex.net.toFixed(4)})</span>
              </span>
            ) : (
              <span className="muted">γράψε μια τιμή</span>
            )}
          </div>
        </div>
      </div>
      <p className="muted mt-3 text-xs">
        {value.priceType === "net"
          ? `Τιμή καταλόγου × ${(1 + value.markupPct / 100).toFixed(2)} (κέρδος) × ${(1 + value.vatPct / 100).toFixed(2)} (ΦΠΑ), μετά στρογγυλοποίηση.`
          : value.markupPct
            ? `Τιμή καταλόγου × ${(1 + value.markupPct / 100).toFixed(2)}, μετά στρογγυλοποίηση.`
            : "Η τιμή του καταλόγου είναι ήδη η τελική."}{" "}
        Το OpenCart αποθηκεύει την τιμή χωρίς ΦΠΑ, γι’ αυτό υπολογίζεται και αυτή.
      </p>
    </fieldset>
  );
}
