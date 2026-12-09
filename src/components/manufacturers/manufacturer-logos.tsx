"use client";

import { useMemo, useState, useTransition } from "react";
import { setManufacturerLogoAction, undoLogoChangeAction } from "@/app/actions/manufacturers";
import { Badge } from "@/components/ui";
import type { LogoChange } from "@/lib/manufacturers/changes";
import type { LogoCandidate } from "@/lib/manufacturers/logo";
import { LogoPicker } from "./logo-picker";

type Row = { id: number; name: string; image: string | null; imageUrl: string | null };

function Thumb({ url, className = "h-10 w-20" }: { url: string | null; className?: string }) {
  if (!url) return <div className={`${className} muted grid place-items-center rounded bg-slate-100 text-[10px]`}>χωρίς</div>;
  return (
    <div className={`${className} grid place-items-center rounded bg-white ring-1 ring-slate-200`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt="" referrerPolicy="no-referrer" loading="lazy" className="max-h-full max-w-full object-contain" />
    </div>
  );
}

export function ManufacturerLogos({
  manufacturers,
  changes,
  shopImageBase,
  aiAvailable,
  supportsLogos,
}: {
  manufacturers: Row[];
  changes: LogoChange[];
  shopImageBase: string | null;
  aiAvailable: boolean;
  supportsLogos: boolean;
}) {
  const [q, setQ] = useState("");
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return manufacturers.filter((m) => (!s || m.name.toLowerCase().includes(s)) && (!onlyMissing || !m.image));
  }, [manufacturers, q, onlyMissing]);
  const missing = manufacturers.filter((m) => !m.image).length;
  const img = (p: string | null) => (p && shopImageBase ? shopImageBase + p : null);

  return (
    <div className="space-y-6">
      <div className="card">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <input className="input w-64" placeholder="Αναζήτηση κατασκευαστή…" value={q} onChange={(e) => setQ(e.target.value)} />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} />
            μόνο χωρίς λογότυπο
          </label>
          <span className="muted ml-auto text-sm">
            {manufacturers.length} κατασκευαστές · {missing} χωρίς λογότυπο
          </span>
        </div>
        <ul className="divide-y divide-slate-100">
          {list.slice(0, 300).map((m) => (
            <li key={m.id} className="py-2">
              <div className="flex items-center gap-3">
                <Thumb url={m.imageUrl} />
                <div className="flex-1">
                  <div className="font-medium">{m.name}</div>
                  <div className="muted font-mono text-[11px]">#{m.id}{m.image ? ` · ${m.image}` : ""}</div>
                </div>
                {supportsLogos && (
                  <button className="btn text-xs" onClick={() => setOpen(open === m.id ? null : m.id)}>
                    {open === m.id ? "Κλείσιμο" : m.image ? "Αλλαγή λογότυπου" : "Προσθήκη λογότυπου"}
                  </button>
                )}
              </div>
              {open === m.id && <Editor m={m} aiAvailable={aiAvailable} onDone={() => setOpen(null)} />}
            </li>
          ))}
        </ul>
        {list.length > 300 && <p className="muted mt-2 text-xs">Εμφανίζονται οι πρώτοι 300 — περιόρισε με την αναζήτηση.</p>}
      </div>

      {changes.length > 0 && (
        <div className="card">
          <h2 className="card-title mb-3">Ιστορικό αλλαγών λογότυπου</h2>
          <ul className="divide-y divide-slate-100 text-sm">
            {changes.map((c) => (
              <ChangeRow key={c.id} c={c} oldUrl={img(c.oldImage)} newUrl={img(c.newImage)} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Editor({ m, aiAvailable, onDone }: { m: Row; aiAvailable: boolean; onDone: () => void }) {
  const [logo, setLogo] = useState<LogoCandidate | null>(null);
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const apply = () =>
    start(async () => {
      if (!logo) return;
      setErr(null);
      const what = m.image ? `ΑΝΤΙΚΑΤΑΣΤΑΣΗ του λογότυπου του «${m.name}»` : `Προσθήκη λογότυπου στον «${m.name}»`;
      if (!confirm(`${what} στο e-shop;\nΤο παλιό αρχείο μένει στον server και η αλλαγή αναιρείται από το Ιστορικό.`)) return;
      const r = await setManufacturerLogoAction(m.id, logo.id);
      if (!r.ok) return setErr(r.error);
      onDone();
    });
  return (
    <div className="mt-3 rounded-lg bg-slate-50 p-3">
      <LogoPicker name={m.name} aiAvailable={aiAvailable} selected={logo} onSelect={setLogo} disabled={pending} />
      {logo && (
        <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-slate-200 pt-3 text-xs">
          <div>
            <div className="muted mb-1">Τώρα</div>
            <Thumb url={m.imageUrl} className="h-14 w-28" />
          </div>
          <span className="text-lg">→</span>
          <div>
            <div className="muted mb-1">Νέο</div>
            <div className="grid h-14 w-28 place-items-center rounded bg-white ring-1 ring-indigo-300">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={logo.dataUrl} alt="" className="max-h-full max-w-full object-contain" />
            </div>
          </div>
          <button className="btn-primary ml-auto" disabled={pending} onClick={apply}>
            {pending ? "…" : m.image ? "Αντικατάσταση στο e-shop" : "Προσθήκη στο e-shop"}
          </button>
        </div>
      )}
      {err && <p className="mt-2 text-xs text-red-600">{err}</p>}
    </div>
  );
}

function ChangeRow({ c, oldUrl, newUrl }: { c: LogoChange; oldUrl: string | null; newUrl: string | null }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const undo = () =>
    start(async () => {
      if (!confirm(`Επαναφορά του προηγούμενου λογότυπου του «${c.name}»;`)) return;
      const r = await undoLogoChangeAction(c.id);
      if (!r.ok) setErr(r.error);
    });
  return (
    <li className="flex flex-wrap items-center gap-3 py-2">
      <span className="muted w-36 text-xs">{new Date(c.createdAt).toLocaleString("el-GR")}</span>
      <span className="w-40 font-medium">{c.name}</span>
      <Thumb url={oldUrl} />
      <span>→</span>
      <Thumb url={newUrl} />
      <span className="ml-auto flex items-center gap-2">
        {c.status === "applied" && <Badge tone="ok">εφαρμόστηκε</Badge>}
        {c.status === "undone" && <Badge tone="neutral">αναιρέθηκε</Badge>}
        {c.status === "failed" && <Badge tone="error">απέτυχε</Badge>}
        {c.status === "applied" && (
          <button className="btn text-xs" disabled={pending} onClick={undo}>
            {pending ? "…" : "Αναίρεση"}
          </button>
        )}
      </span>
      {(err || c.error) && <p className="w-full text-xs text-red-600">{err ?? c.error}</p>}
    </li>
  );
}
