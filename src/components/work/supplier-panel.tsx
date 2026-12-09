"use client";

import { useState, useTransition } from "react";
import { pickCandidateAction, saveSupplierTextAction, searchSupplierAction } from "@/app/actions/work";
import { Notice, formatDate } from "@/components/ui";
import type { ItemWork } from "@/lib/work/types";

export function SupplierPanel({
  itemId,
  locked,
  defaultQuery,
  hasSearchUrl,
  work,
}: {
  itemId: number;
  locked: boolean;
  defaultQuery: string;
  hasSearchUrl: boolean;
  work: ItemWork;
}) {
  const [query, setQuery] = useState(work.searchQuery ?? defaultQuery);
  const [manualUrl, setManualUrl] = useState("");
  const [text, setText] = useState(work.supplierText ?? "");
  const [msg, setMsg] = useState<{ tone: "ok" | "error" | "info"; text: string } | null>(null);
  const [pending, start] = useTransition();
  const [busyUrl, setBusyUrl] = useState<string | null>(null);

  const search = () =>
    start(async () => {
      setMsg(null);
      const r = await searchSupplierAction(itemId, query);
      if (!r.ok) setMsg({ tone: "error", text: r.error });
      else if (r.data.direct) setMsg({ tone: "ok", text: "Ο προμηθευτής άνοιξε απευθείας τη σελίδα του προϊόντος — φορτώθηκε." });
      else {
        const d = r.data.diagnostic;
        setMsg({
          tone: r.data.count ? "info" : "error",
          text: r.data.count
            ? `${r.data.count} αποτελέσματα.`
            : `Κανένα αποτέλεσμα — δοκίμασε άλλο όρο ή επικόλλησε URL.` +
              (d
                ? ` (Σελίδα που ήρθε: «${d.pageTitle || "χωρίς τίτλο"}», ${Math.round(d.bytes / 1024)} KB, ${d.links} σύνδεσμοι, ${d.productCards} κάρτες προϊόντων${d.savedTo ? " — αποθηκεύτηκε για έλεγχο" : ""}.)`
                : ""),
        });
      }
    });

  const pick = (url: string) =>
    start(async () => {
      setMsg(null);
      setBusyUrl(url);
      const r = await pickCandidateAction(itemId, url);
      setBusyUrl(null);
      if (!r.ok) setMsg({ tone: "error", text: r.error });
      else {
        setMsg({ tone: "ok", text: `Φορτώθηκε: ${r.data.images} εικόνες, ${r.data.hasText ? "με" : "χωρίς"} περιγραφή.` });
        setManualUrl("");
      }
    });

  return (
    <section className="card space-y-4">
      <div>
        <h2 className="card-title">Αναζήτηση στο site του προμηθευτή</h2>
        <p className="muted text-sm">
          Μόνο ανάγνωση (GET). Διάλεξε το σωστό αποτέλεσμα — από τη σελίδα του θα πάρουμε τίτλο, περιγραφή και εικόνες.
        </p>
      </div>

      {!hasSearchUrl && <Notice tone="warn">Ο προμηθευτής δεν έχει «URL αναζήτησης» — όρισέ το στο προφίλ του ή επικόλλησε URL προϊόντος παρακάτω.</Notice>}

      <div className="flex flex-wrap gap-2">
        <input className="input max-w-xs font-mono" value={query} onChange={(e) => setQuery(e.target.value)} disabled={locked || pending} />
        <button className="btn-primary" onClick={search} disabled={locked || pending || !hasSearchUrl || !query.trim()}>
          {pending && !busyUrl ? "Αναζήτηση…" : "Αναζήτηση"}
        </button>
        {work.searchUrl && (
          <a className="btn" href={work.searchUrl} target="_blank" rel="noreferrer noopener">
            Άνοιγμα στο site ↗
          </a>
        )}
        {work.searchedAt && <span className="muted self-center text-xs">τελευταία: {formatDate(work.searchedAt)}</span>}
      </div>
      {work.searchError && <Notice tone="error">{work.searchError}</Notice>}
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      {work.candidates && work.candidates.length > 0 && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {work.candidates.map((c) => {
            const selected = c.url === work.supplierUrl;
            return (
              <div
                key={c.url}
                className={`flex flex-col rounded-lg border p-2 text-xs ${selected ? "border-emerald-500 ring-2 ring-emerald-500/30" : "border-black/10 dark:border-white/10"}`}
              >
                <div className="mb-2 flex aspect-square items-center justify-center overflow-hidden rounded bg-white">
                  {c.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={c.image} alt="" referrerPolicy="no-referrer" className="max-h-full max-w-full object-contain" loading="lazy" />
                  ) : (
                    <span className="muted">χωρίς εικόνα</span>
                  )}
                </div>
                <div className="mb-2 line-clamp-3 flex-1 font-medium">{c.title || c.url}</div>
                <div className="flex gap-1">
                  <button className={selected ? "btn" : "btn-primary"} disabled={locked || pending} onClick={() => pick(c.url)}>
                    {busyUrl === c.url ? "…" : selected ? "Επιλεγμένο" : "Επιλογή"}
                  </button>
                  <a className="btn" href={c.url} target="_blank" rel="noreferrer noopener" title="Άνοιγμα">
                    ↗
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <input
          className="input flex-1 font-mono"
          placeholder="ή επικόλλησε το URL της σελίδας του προϊόντος στον προμηθευτή"
          value={manualUrl}
          onChange={(e) => setManualUrl(e.target.value)}
          disabled={locked || pending}
        />
        <button className="btn" disabled={locked || pending || !/^https?:\/\//.test(manualUrl)} onClick={() => pick(manualUrl.trim())}>
          Φόρτωση σελίδας
        </button>
      </div>

      {work.supplierUrl && (
        <div className="space-y-2 rounded-lg bg-black/[0.03] p-3 dark:bg-white/[0.04]">
          <div className="text-sm">
            <span className="muted">Σελίδα προμηθευτή:</span>{" "}
            <a className="text-blue-600 underline" href={work.supplierUrl} target="_blank" rel="noreferrer noopener">
              {work.supplierTitle || work.supplierUrl}
            </a>
          </div>
          <label className="label">Κείμενο προμηθευτή (πηγή για το AI — μπορείς να το διορθώσεις)</label>
          <textarea
            className="input min-h-32 font-mono text-xs"
            value={text}
            disabled={locked}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => {
              if (text !== (work.supplierText ?? "")) void saveSupplierTextAction(itemId, text);
            }}
          />
        </div>
      )}
    </section>
  );
}
