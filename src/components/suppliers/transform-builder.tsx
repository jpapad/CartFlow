"use client";

import { useState } from "react";
import { Badge } from "@/components/ui";
import { STEP_LABELS, defaultStep, type TransformStep, type TransformStepType } from "@/lib/suppliers/schema";
import { applyTransform, buildSearchUrl } from "@/lib/suppliers/transform";

type Props = {
  steps: TransformStep[];
  onChange: (steps: TransformStep[]) => void;
  sampleCodes: string[];
  onSamplesChange: (codes: string[]) => void;
  searchUrlTemplate: string;
  errors: Record<string, string>;
};

export function TransformBuilder({ steps, onChange, sampleCodes, onSamplesChange, searchUrlTemplate, errors }: Props) {
  const [newType, setNewType] = useState<TransformStepType>("stripSuffix");
  const [testCode, setTestCode] = useState("");
  const [samplesText, setSamplesText] = useState(sampleCodes.join("\n"));

  const update = (i: number, patch: Partial<TransformStep>) =>
    onChange(steps.map((s, j) => (j === i ? ({ ...s, ...patch } as TransformStep) : s)));
  const remove = (i: number) => onChange(steps.filter((_, j) => j !== i));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };

  const previewCodes = [...(testCode.trim() ? [testCode.trim()] : []), ...sampleCodes];

  return (
    <div className="space-y-4">
      <ol className="space-y-2">
        {steps.map((s, i) => (
          <li key={i} className="rounded-lg border border-black/10 p-3 dark:border-white/10">
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs opacity-60">{i + 1}.</span>
              <span className="text-sm font-medium">{STEP_LABELS[s.type]}</span>
              <div className="ml-auto flex gap-1">
                <button type="button" className="btn px-2 py-0.5" onClick={() => move(i, -1)} aria-label="Πάνω">↑</button>
                <button type="button" className="btn px-2 py-0.5" onClick={() => move(i, 1)} aria-label="Κάτω">↓</button>
                <button type="button" className="btn-danger px-2 py-0.5" onClick={() => remove(i)} aria-label="Διαγραφή">✕</button>
              </div>
            </div>
            <StepFields step={s} onChange={(p) => update(i, p)} />
            {Object.entries(errors)
              .filter(([k]) => k.startsWith(`searchTransform.${i}`))
              .map(([k, v]) => (
                <p key={k} className="mt-1 text-xs text-red-600">{v}</p>
              ))}
          </li>
        ))}
      </ol>

      <div className="flex gap-2">
        <select className="input max-w-xs" value={newType} onChange={(e) => setNewType(e.target.value as TransformStepType)}>
          {Object.entries(STEP_LABELS).map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>
        <button type="button" className="btn" onClick={() => onChange([...steps, defaultStep(newType)])}>
          + Προσθήκη βήματος
        </button>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <label className="label">Δοκιμή με κωδικό</label>
          <input className="input font-mono" value={testCode} onChange={(e) => setTestCode(e.target.value)} placeholder="Πλήρης κωδικός από τον κατάλογο" />
        </div>
        <div>
          <label className="label">Δείγματα πραγματικών κωδικών (αποθηκεύονται)</label>
          <textarea
            className="input min-h-20 font-mono"
            value={samplesText}
            onChange={(e) => {
              setSamplesText(e.target.value);
              onSamplesChange([...new Set(e.target.value.split(/\n+/).map((x) => x.trim()).filter(Boolean))]);
            }}
            placeholder="ένας ανά γραμμή"
          />
        </div>
      </div>

      {previewCodes.length > 0 && (
        <table className="table">
          <thead>
            <tr>
              <th>Πλήρης κωδικός → model/sku στο OpenCart</th>
              <th>Αναζήτηση στον προμηθευτή</th>
              <th>Βήματα</th>
            </tr>
          </thead>
          <tbody>
            {previewCodes.map((code, idx) => {
              const r = applyTransform(code, steps);
              const url = searchUrlTemplate ? buildSearchUrl(searchUrlTemplate, r.output) : null;
              return (
                <tr key={`${code}-${idx}`}>
                  <td className="font-mono">{code}</td>
                  <td>
                    <span className="font-mono font-semibold">{r.output || "∅"}</span>{" "}
                    {r.error && <Badge tone="error">{r.error}</Badge>}
                    {url && !r.error && (
                      <a className="ml-2 text-xs text-blue-600 underline" href={url} target="_blank" rel="noreferrer noopener">
                        άνοιγμα ↗
                      </a>
                    )}
                  </td>
                  <td className="font-mono text-xs opacity-70">{r.trace.map((t) => t.output).join(" → ")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

function StepFields({ step, onChange }: { step: TransformStep; onChange: (p: Partial<TransformStep>) => void }) {
  const txt = (key: string, label: string, value: string, mono = true) => (
    <label className="flex-1">
      <span className="label">{label}</span>
      <input className={`input ${mono ? "font-mono" : ""}`} value={value} onChange={(e) => onChange({ [key]: e.target.value } as Partial<TransformStep>)} />
    </label>
  );
  const num = (key: string, label: string, value: number) => (
    <label className="w-32">
      <span className="label">{label}</span>
      <input
        type="number"
        className="input"
        value={value}
        onChange={(e) => onChange({ [key]: Number(e.target.value) } as Partial<TransformStep>)}
      />
    </label>
  );

  let fields: React.ReactNode = null;
  switch (step.type) {
    case "removeChars":
      fields = txt("chars", "Χαρακτήρες προς αφαίρεση", step.chars);
      break;
    case "takeFirst":
    case "takeLast":
      fields = num("n", "N", step.n);
      break;
    case "stripSuffix":
      fields = txt("pattern", "Regex κατάληξης (αγκυρώνεται στο τέλος)", step.pattern);
      break;
    case "stripPrefix":
      fields = txt("pattern", "Regex προθέματος (αγκυρώνεται στην αρχή)", step.pattern);
      break;
    case "splitTake":
      fields = (
        <>
          {txt("separator", "Διαχωριστικό", step.separator)}
          {num("index", "Τμήμα # (0=πρώτο, -1=τελευταίο)", step.index)}
        </>
      );
      break;
    case "regexReplace":
      fields = (
        <>
          {txt("pattern", "Regex", step.pattern)}
          {txt("replacement", "Αντικατάσταση", step.replacement)}
          <label className="w-24">
            <span className="label">Flags</span>
            <input className="input font-mono" value={step.flags} onChange={(e) => onChange({ flags: e.target.value })} />
          </label>
        </>
      );
      break;
    case "regexExtract":
      fields = (
        <>
          {txt("pattern", "Regex", step.pattern)}
          {num("group", "Ομάδα", step.group)}
        </>
      );
      break;
  }
  return fields ? <div className="mt-2 flex flex-wrap gap-2">{fields}</div> : null;
}
