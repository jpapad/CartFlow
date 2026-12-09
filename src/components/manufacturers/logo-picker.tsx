"use client";

import { useRef, useState, useTransition } from "react";
import { findLogosAction, uploadLogoAction } from "@/app/actions/manufacturers";
import type { BrandSite, LogoCandidate } from "@/lib/manufacturers/logo";

/** Checkerboard so transparent logos are visible. */
const CHECKER = {
  backgroundImage:
    "linear-gradient(45deg,#e5e7eb 25%,transparent 25%),linear-gradient(-45deg,#e5e7eb 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#e5e7eb 75%),linear-gradient(-45deg,transparent 75%,#e5e7eb 75%)",
  backgroundSize: "12px 12px",
  backgroundPosition: "0 0,0 6px,6px -6px,-6px 0",
  backgroundColor: "#fff",
};

const host = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return u;
  }
};

/**
 * Finds logo candidates (official site via AI, a site the user types, or an uploaded file) and lets the
 * user pick ONE. Nothing is sent to the shop here — the parent decides what to do with the chosen id.
 */
export function LogoPicker({
  name,
  context = "",
  aiAvailable,
  selected,
  onSelect,
  disabled,
}: {
  name: string;
  context?: string;
  aiAvailable: boolean;
  selected: LogoCandidate | null;
  onSelect: (c: LogoCandidate | null) => void;
  disabled?: boolean;
}) {
  const [sites, setSites] = useState<BrandSite[]>([]);
  const [site, setSite] = useState<string | null>(null);
  const [siteInput, setSiteInput] = useState("");
  const [cands, setCands] = useState<LogoCandidate[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);

  const search = (siteUrl?: string) =>
    start(async () => {
      setMsg(siteUrl ? `Διαβάζω το ${host(siteUrl)}…` : "Ψάχνω το επίσημο site της μάρκας… (10–40″)");
      const r = await findLogosAction({ name, context, siteUrl });
      if (!r.ok) return setMsg(r.error);
      if (r.data.sites.length) setSites(r.data.sites);
      setSite(r.data.site);
      setCands(r.data.candidates);
      onSelect(null);
      setMsg(
        !r.data.site
          ? "Δεν βρέθηκε επίσημο site με σιγουριά — γράψε το site της μάρκας ή ανέβασε αρχείο."
          : r.data.candidates.length
            ? null
            : `Δεν βρέθηκε λογότυπο στο ${host(r.data.site)} — δοκίμασε άλλο site ή ανέβασε αρχείο.`,
      );
    });

  const upload = (f: File) =>
    start(async () => {
      setMsg(null);
      const fd = new FormData();
      fd.append("file", f);
      const r = await uploadLogoAction(fd);
      if (!r.ok) return setMsg(r.error);
      setCands((c) => [r.data, ...c]);
      onSelect(r.data);
    });

  const busy = pending || disabled;
  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn h-8 text-xs" disabled={busy || !aiAvailable} title={aiAvailable ? "" : "Χρειάζεται ANTHROPIC_API_KEY"} onClick={() => search()}>
          {pending ? "…" : "Βρες λογότυπο"}
        </button>
        <span className="muted">ή site:</span>
        <input
          className="input h-8 w-48 text-xs"
          placeholder="π.χ. mtx-brand.com"
          value={siteInput}
          disabled={busy}
          onChange={(e) => setSiteInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && siteInput.trim() && search(siteInput.trim())}
        />
        <button type="button" className="btn h-8 text-xs" disabled={busy || !siteInput.trim()} onClick={() => search(siteInput.trim())}>
          Από αυτό
        </button>
        <button type="button" className="btn h-8 text-xs" disabled={busy} onClick={() => fileRef.current?.click()}>
          Ανέβασμα αρχείου
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) upload(f);
          }}
        />
      </div>

      {sites.length > 0 && (
        <ul className="space-y-0.5">
          {sites.map((s) => (
            <li key={s.url} className="flex flex-wrap items-center gap-2">
              <a className="underline" href={s.url} target="_blank" rel="noreferrer noopener">
                {host(s.url)}
              </a>
              <span className="muted">{s.why}</span>
              {site && host(site) !== host(s.url) && (
                <button type="button" className="underline" disabled={busy} onClick={() => search(s.url)}>
                  δοκίμασε αυτό
                </button>
              )}
              {site && host(site) === host(s.url) && <span className="muted">(διαβάστηκε)</span>}
            </li>
          ))}
        </ul>
      )}

      {msg && <p className="muted">{msg}</p>}

      {cands.length > 0 && (
        <>
          <p className="muted">Διάλεξε το σωστό λογότυπο (κλικ). Έλεγξε ότι είναι της σωστής εταιρείας.</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {cands.map((c) => {
              const on = selected?.id === c.id;
              return (
                <button
                  type="button"
                  key={c.id}
                  disabled={busy}
                  onClick={() => onSelect(on ? null : c)}
                  className={`rounded-lg p-1 text-left ring-2 ${on ? "ring-indigo-500" : "ring-transparent hover:ring-slate-300"}`}
                >
                  <div className="grid h-20 place-items-center rounded" style={CHECKER}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={c.dataUrl} alt="" className="max-h-18 max-w-full object-contain" />
                  </div>
                  <div className="mt-1 truncate">
                    {on ? "✓ " : ""}
                    {c.kind}
                  </div>
                  <div className="muted truncate" title={c.source}>
                    {host(c.source)} · {c.width}×{c.height}
                  </div>
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
