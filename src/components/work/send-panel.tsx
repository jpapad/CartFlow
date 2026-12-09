"use client";

import { useState, useTransition } from "react";
import { previewAction, sendAction, setReadyAction } from "@/app/actions/work";
import { Badge, Notice } from "@/components/ui";
import type { InsertPreview } from "@/lib/work/compose";
import type { AiResult, SendStatus } from "@/lib/work/types";

export function SendPanel({
  itemId,
  locked,
  ready,
  sendStatus,
  sendError,
  ocProductId,
  catalogueTitle,
  supplierTitle,
  ai,
}: {
  itemId: number;
  locked: boolean;
  ready: boolean;
  sendStatus: SendStatus;
  sendError: string | null;
  ocProductId: number | null;
  catalogueTitle: string;
  supplierTitle: string | null;
  ai: AiResult | null;
}) {
  const [preview, setPreview] = useState<InsertPreview | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "error" | "info" | "warn"; text: string; details?: unknown } | null>(null);
  const [pending, start] = useTransition();

  const load = () =>
    start(async () => {
      setMsg(null);
      const r = await previewAction(itemId);
      if (!r.ok) return setMsg({ tone: "error", text: r.error });
      setPreview(r.data);
    });

  const dry = () =>
    start(async () => {
      setMsg(null);
      const r = await sendAction(itemId, true);
      if (!r.ok) return setMsg({ tone: "error", text: r.error });
      if (r.data.ok) setMsg({ tone: "ok", text: "Dry-run επιτυχές: όλοι οι έλεγχοι πέρασαν στο OpenCart και έγινε ROLLBACK — δεν γράφτηκε τίποτα.", details: r.data.details });
      else setMsg({ tone: "error", text: r.data.error });
    });

  const send = () =>
    start(async () => {
      if (!confirm("Δημιουργία ΝΕΟΥ προϊόντος στο OpenCart (ανενεργό, status=0); Δεν αγγίζει κανένα υπάρχον προϊόν.")) return;
      setMsg(null);
      const r = await sendAction(itemId, false);
      if (!r.ok) return setMsg({ tone: "error", text: r.error });
      if (r.data.ok) setMsg({ tone: "ok", text: `Δημιουργήθηκε: product_id ${r.data.productId} (ανενεργό).`, details: r.data.details });
      else setMsg({ tone: "error", text: r.data.error });
    });

  const toggleReady = () =>
    start(async () => {
      const r = await setReadyAction(itemId, !ready);
      if (!r.ok) setMsg({ tone: "error", text: r.error });
    });

  return (
    <section className="card space-y-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1">
          <h2 className="card-title">Προεπισκόπηση & Diff → OpenCart</h2>
          <p className="muted text-sm">
            Δημιουργείται <b>μόνο νέο</b> προϊόν, πάντα <b>ανενεργό (status=0)</b>. Πριν από κάθε αποστολή ο κωδικός ξαναελέγχεται στο OpenCart.
          </p>
        </div>
        <button className="btn" disabled={pending} onClick={load}>
          {pending ? "…" : "Έλεγχος & προεπισκόπηση"}
        </button>
      </div>

      {sendStatus === "error" && sendError && <Notice tone="error" title="Τελευταία αποστολή απέτυχε">{sendError}</Notice>}
      {locked && <Notice tone="ok">Στάλθηκε · product_id {ocProductId}.</Notice>}

      {preview && (
        <div className="space-y-3">
          {preview.problems.length > 0 && (
            <Notice tone="error" title="Πρέπει να διορθωθούν">
              <ul className="list-disc pl-4">
                {preview.problems.map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            </Notice>
          )}
          {preview.warnings.length > 0 && (
            <Notice tone="warn" title="Προσοχή">
              <ul className="list-disc pl-4">
                {preview.warnings.map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            </Notice>
          )}

          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>Πεδίο OpenCart</th>
                  <th>Πηγή (κατάλογος / προμηθευτής)</th>
                  <th>Πρόταση AI</th>
                  <th>Τελικό (θα γραφτεί)</th>
                </tr>
              </thead>
              <tbody>
                <Row k="model = sku" src={preview.code} final={preview.code} mono />
                <Row k="status" final="0 (ανενεργό)" />
                <PreviewNameRow catalogueTitle={catalogueTitle} supplierTitle={supplierTitle} ai={ai} preview={preview} />
                <Row k="Κατηγορίες" ai={ai?.category_ids.join(", ")} final={preview.categories.map((c) => `${c.path} (#${c.id})`).join(" · ")} />
                <Row k="Κατασκευαστής" final={preview.manufacturer ?? "—"} />
                <Row k="Φορολ. κλάση" final={preview.taxClass ? `${preview.taxClass} (${preview.vatPercent}%)` : "—"} />
                <Row k="Κατάσταση αποθέματος" final={preview.stockStatus ?? "(προεπιλογή καταστήματος)"} />
                <Row
                  k="Τιμή"
                  final={
                    preview.priceNet == null
                      ? "—"
                      : preview.priceGross === preview.priceNet
                        ? `${preview.priceNet.toFixed(2)} τελική (χωρίς φορολογική κλάση)`
                        : `${preview.priceNet.toFixed(4)} χωρίς ΦΠΑ · ${preview.priceGross?.toFixed(2)} με ΦΠΑ`
                  }
                />
                <Row k="SEO URL" ai={ai?.seo_keyword} final={preview.seoKeyword ?? "—"} mono />
                <Row k="Γλώσσες" final={preview.languages.map((l) => l.name).join(", ")} />
                <Row
                  k="Εικόνες"
                  final={
                    preview.imageFiles.length
                      ? preview.imageFiles.map((f, i) => `image/${preview.imageSubfolder}/${f}${i === 0 ? " (κύρια)" : ""}`).join("\n")
                      : "—"
                  }
                  mono
                />
              </tbody>
            </table>
          </div>

          <div>
            <div className="label">Περιγραφή όπως θα αποθηκευτεί (μετά τον καθαρισμό HTML)</div>
            <div
              className="rounded-lg border border-black/10 p-3 text-sm dark:border-white/10 [&_li]:ml-5 [&_li]:list-disc [&_p]:mb-2"
              // Server-side whitelist-sanitized HTML (see lib/ai/sanitize.ts).
              dangerouslySetInnerHTML={{ __html: preview.descriptionHtml || "<p><em>(κενή)</em></p>" }}
            />
          </div>

          <div className="rounded-lg bg-black/[0.03] p-3 text-xs dark:bg-white/[0.04]">
            <b>Τι θα γίνει στη βάση του OpenCart (μόνο INSERT, νέο product_id):</b> 1 γραμμή <span className="font-mono">product</span> ·{" "}
            {preview.languages.length} <span className="font-mono">product_description</span> · 1 <span className="font-mono">product_to_store</span> ·{" "}
            {preview.categories.length} <span className="font-mono">product_to_category</span> · {Math.max(0, preview.imageFiles.length - 1)}{" "}
            <span className="font-mono">product_image</span> · {preview.languages.length} <span className="font-mono">seo_url</span> ·{" "}
            {preview.imageFiles.length} νέα αρχεία εικόνας. Κανένα UPDATE/DELETE.
          </div>
        </div>
      )}

      {msg && (
        <Notice tone={msg.tone}>
          {msg.text}
          {msg.details != null && <pre className="mt-2 max-h-48 overflow-auto text-xs whitespace-pre-wrap">{JSON.stringify(msg.details, null, 2)}</pre>}
        </Notice>
      )}

      {!locked && (
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn" disabled={pending || !preview?.ok} onClick={dry} title="Όλοι οι έλεγχοι και τα INSERT μέσα σε transaction και μετά ROLLBACK">
            Dry-run στο OpenCart
          </button>
          <button className="btn" disabled={pending || (!ready && !preview?.ok)} onClick={toggleReady}>
            {ready ? "Αφαίρεση από «έτοιμα»" : "Σήμανση ως έτοιμο (για παρτίδα)"}
          </button>
          {ready && <Badge tone="info">έτοιμο</Badge>}
          <button className="btn-primary ml-auto" disabled={pending || !preview?.ok} onClick={send}>
            Δημιουργία στο OpenCart (status=0)
          </button>
        </div>
      )}
      {!preview && !locked && <p className="muted text-xs">Πάτα «Έλεγχος & προεπισκόπηση» για να ενεργοποιηθεί η αποστολή.</p>}
    </section>
  );
}

function Row({ k, src, ai, final, mono }: { k: string; src?: string | null; ai?: string | null; final: string; mono?: boolean }) {
  const changed = ai != null && ai !== "" && ai !== final;
  return (
    <tr>
      <td className="whitespace-nowrap font-medium">{k}</td>
      <td className={`muted ${mono ? "font-mono text-xs" : ""}`}>{src ?? ""}</td>
      <td className={`muted ${mono ? "font-mono text-xs" : ""}`}>{ai ?? ""}</td>
      <td className={`${mono ? "font-mono text-xs" : ""} whitespace-pre-line ${changed ? "bg-amber-50 dark:bg-amber-500/10" : ""}`}>
        {final}
        {changed && <span className="ml-1 text-xs text-amber-700 dark:text-amber-300">(αλλαγμένο από εσένα)</span>}
      </td>
    </tr>
  );
}

function PreviewNameRow({
  catalogueTitle,
  supplierTitle,
  ai,
  preview,
}: {
  catalogueTitle: string;
  supplierTitle: string | null;
  ai: AiResult | null;
  preview: InsertPreview;
}) {
  const diff = (a: string | undefined, b: string | null) => (a != null && b != null && a !== b ? "bg-amber-50 dark:bg-amber-500/10" : "");
  return (
    <tr>
      <td className="font-medium">Τίτλος / meta</td>
      <td className="muted text-xs">
        <div>Κατάλογος: {catalogueTitle || "—"}</div>
        {supplierTitle && <div>Προμηθευτής: {supplierTitle}</div>}
      </td>
      <td className="muted text-xs">
        {ai ? (
          <>
            <div>{ai.name}</div>
            <div className="mt-1">{ai.meta_title}</div>
            <div className="mt-1">{ai.meta_description}</div>
          </>
        ) : (
          "—"
        )}
      </td>
      <td className="text-xs">
        <div className={`font-semibold ${diff(ai?.name, preview.name)}`}>{preview.name ?? "—"}</div>
        <div className={`mt-1 ${diff(ai?.meta_title, preview.metaTitle)}`}>{preview.metaTitle ?? "—"}</div>
        <div className={`mt-1 ${diff(ai?.meta_description, preview.metaDescription)}`}>{preview.metaDescription ?? "—"}</div>
      </td>
    </tr>
  );
}
