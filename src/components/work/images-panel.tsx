"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import { imageCommandAction, importSupplierImageAction, reprocessImageAction } from "@/app/actions/work";
import { IconUpload } from "@/components/icons";
import { Badge, Notice } from "@/components/ui";
import type { ImageOptions } from "@/lib/images/pipeline-types";
import type { ItemImage } from "@/lib/work/types";

export function ImagesPanel({
  itemId,
  locked,
  images,
  supplierImages,
  code,
  externalBg = false,
  aiBg = false,
}: {
  externalBg?: boolean;
  aiBg?: boolean;
  itemId: number;
  locked: boolean;
  images: ItemImage[];
  supplierImages: string[];
  code: string;
}) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ tone: "ok" | "error" | "info"; text: string } | null>(null);
  const [pending, start] = useTransition();
  const [uploading, setUploading] = useState(0);
  const [drag, setDrag] = useState(false);
  const imported = new Set(images.map((i) => i.sourceUrl).filter(Boolean));

  const upload = useCallback(
    async (files: File[], source: "paste" | "upload") => {
      if (locked) return;
      setMsg(null);
      setUploading((n) => n + files.length);
      for (const f of files) {
        try {
          const res = await fetch(`/api/image-upload?item=${itemId}&source=${source}`, {
            method: "POST",
            headers: { "Content-Type": f.type || "application/octet-stream" },
            body: f,
          });
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          if (!res.ok) setMsg({ tone: "error", text: body.error ?? `HTTP ${res.status}` });
        } catch {
          setMsg({ tone: "error", text: "Αποτυχία ανεβάσματος." });
        } finally {
          setUploading((n) => n - 1);
        }
      }
      router.refresh();
    },
    [itemId, locked, router],
  );

  // Ctrl+V / Cmd+V anywhere on the page (except while typing in a field) adds the clipboard image.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const files = [...(e.clipboardData?.items ?? [])]
        .filter((i) => i.kind === "file" && i.type.startsWith("image/"))
        .map((i) => i.getAsFile())
        .filter((f): f is File => !!f);
      if (files.length) {
        e.preventDefault();
        void upload(files, "paste");
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [upload]);

  const importUrl = (url: string) =>
    start(async () => {
      setMsg(null);
      const r = await importSupplierImageAction(itemId, url);
      if (!r.ok) setMsg({ tone: "error", text: r.error });
    });

  const importAll = () =>
    start(async () => {
      setMsg(null);
      let ok = 0;
      const errors: string[] = [];
      for (const u of supplierImages.filter((u) => !imported.has(u))) {
        const r = await importSupplierImageAction(itemId, u);
        if (r.ok) ok++;
        else errors.push(r.error);
      }
      setMsg({ tone: errors.length ? "error" : "ok", text: `Εισήχθησαν ${ok}.${errors.length ? ` Σφάλματα: ${errors.join(" · ")}` : ""}` });
    });

  const approvedOrder = images.filter((i) => i.approved);

  return (
    <section className="card space-y-4">
      <div>
        <h2 className="card-title">Εικόνες προϊόντος</h2>
        <p className="muted text-sm">
          Κάθε εικόνα γίνεται 1000×1000 JPEG σε καθαρό λευκό φόντο (#FFFFFF). Στο OpenCart ανεβαίνουν μόνο οι <b>εγκεκριμένες</b>, με τη
          σειρά τους (η 1η = κύρια), ως <span className="font-mono">{code.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.jpg</span>,{" "}
          <span className="font-mono">…-2.jpg</span> κ.λπ. Επικόλληση με <b>Ctrl+V / Cmd+V</b> οπουδήποτε στη σελίδα.
        </p>
      </div>

      {supplierImages.length > 0 && (
        <div>
          <div className="mb-2 flex items-center gap-2">
            <span className="label mb-0">Εικόνες από τη σελίδα του προμηθευτή</span>
            <button className="btn" disabled={locked || pending} onClick={importAll}>
              Εισαγωγή όλων
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {supplierImages.map((u) => (
              <div key={u} className="w-28 rounded-lg border border-black/10 p-1 text-center text-xs dark:border-white/10">
                <div className="flex h-24 items-center justify-center overflow-hidden rounded bg-white">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={u} alt="" referrerPolicy="no-referrer" className="max-h-full max-w-full object-contain" loading="lazy" />
                </div>
                <button className="btn mt-1 w-full justify-center" disabled={locked || pending || imported.has(u)} onClick={() => importUrl(u)}>
                  {imported.has(u) ? "✓" : "Εισαγωγή"}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <label
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith("image/"));
          if (files.length) void upload(files, "upload");
        }}
        className={`flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed px-4 py-8 text-center transition ${
          locked ? "pointer-events-none opacity-50" : ""
        } ${drag ? "border-indigo-500 bg-primary-soft" : "border-[var(--border)] hover:border-indigo-400 hover:bg-surface-2"}`}
      >
        <span className="grid size-11 place-items-center rounded-2xl bg-primary-soft text-primary">
          <IconUpload />
        </span>
        <span className="text-sm font-medium">
          {uploading > 0 || pending ? "Επεξεργασία…" : "Σύρε εικόνες εδώ, κάνε κλικ για επιλογή, ή πάτα Ctrl+V / Cmd+V"}
        </span>
        <span className="muted text-xs">JPEG, PNG, WebP, AVIF… έως 25MB · γίνονται αυτόματα 1000×1000 σε λευκό φόντο</span>
        <input
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          disabled={locked}
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = "";
            if (files.length) void upload(files, "upload");
          }}
        />
      </label>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      {images.length === 0 ? (
        <p className="muted text-sm">Καμία εικόνα ακόμα.</p>
      ) : (
        <div className="space-y-3">
          {images.map((img, idx) => (
            <ImageRow
              key={img.id}
              img={img}
              externalBg={externalBg}
              aiBg={aiBg}
              locked={locked}
              first={idx === 0}
              last={idx === images.length - 1}
              approvedIndex={approvedOrder.findIndex((a) => a.id === img.id)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function ImageRow({
  img,
  locked,
  first,
  last,
  approvedIndex,
  externalBg,
  aiBg,
}: {
  externalBg: boolean;
  aiBg: boolean;
  img: ItemImage;
  locked: boolean;
  first: boolean;
  last: boolean;
  approvedIndex: number;
}) {
  const [opts, setOpts] = useState<ImageOptions>(img.options);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const v = `${img.id}-${img.bytes ?? 0}-${JSON.stringify(img.options)}`;

  const cmd = (c: "approve" | "unapprove" | "up" | "down" | "delete") =>
    start(async () => {
      setError(null);
      if (c === "delete" && !confirm("Διαγραφή της εικόνας (μόνο τοπικά);")) return;
      const r = await imageCommandAction(img.id, c);
      if (!r.ok) setError(r.error);
    });

  const reprocess = () =>
    start(async () => {
      setError(null);
      const r = await reprocessImageAction(img.id, opts);
      if (!r.ok) setError(r.error);
    });

  return (
    <div className={`rounded-lg border p-3 ${img.approved ? "border-emerald-500/60" : "border-black/10 dark:border-white/10"}`}>
      <div className="flex flex-wrap gap-4">
        <figure className="w-48">
          <figcaption className="label">Πριν</figcaption>
          <div className="flex h-48 items-center justify-center overflow-hidden rounded bg-[repeating-conic-gradient(#ddd_0_25%,#fff_0_50%)] bg-[length:16px_16px]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/images/${img.id}?v=orig&k=${v}`} alt="" className="max-h-full max-w-full object-contain" />
          </div>
          <div className="muted mt-1 truncate text-xs" title={img.sourceUrl ?? ""}>
            {img.source === "supplier" ? "προμηθευτής" : img.source === "paste" ? "επικόλληση" : "αρχείο"}
          </div>
        </figure>
        <figure className="w-48">
          <figcaption className="label">Μετά (1000×1000)</figcaption>
          <div className="flex h-48 items-center justify-center overflow-hidden rounded border border-black/10 bg-white dark:border-white/10">
            {img.hasProcessed ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/api/images/${img.id}?v=proc&k=${v}`} alt="" className="max-h-full max-w-full object-contain" />
            ) : (
              <span className="muted text-xs">—</span>
            )}
          </div>
          <div className="muted mt-1 text-xs">{img.bytes ? `${Math.round(img.bytes / 1024)} KB · JPEG` : ""}</div>
        </figure>
        <div className="min-w-60 flex-1 space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            {img.approved ? (
              <Badge tone="ok">{approvedIndex === 0 ? "Εγκεκριμένη · ΚΥΡΙΑ" : `Εγκεκριμένη · #${approvedIndex + 1}`}</Badge>
            ) : (
              <Badge>Μη εγκεκριμένη</Badge>
            )}
            <button className={img.approved ? "btn" : "btn-primary"} disabled={locked || pending || !img.hasProcessed} onClick={() => cmd(img.approved ? "unapprove" : "approve")}>
              {img.approved ? "Αφαίρεση έγκρισης" : "Έγκριση"}
            </button>
            <button className="btn" disabled={locked || pending || first} onClick={() => cmd("up")} title="Πάνω">
              ↑
            </button>
            <button className="btn" disabled={locked || pending || last} onClick={() => cmd("down")} title="Κάτω">
              ↓
            </button>
            <button className="btn-danger ml-auto" disabled={locked || pending} onClick={() => cmd("delete")}>
              Διαγραφή
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs">
              Φόντο
              <select
                className="input"
                value={opts.background}
                disabled={locked}
                onChange={(e) => setOpts({ ...opts, background: e.target.value as ImageOptions["background"] })}
              >
                <option value="ai" disabled={!aiBg}>
                  {aiBg ? "Αφαίρεση φόντου με AI (τοπικά)" : "Αφαίρεση φόντου με AI — λείπει το μοντέλο (npm run bg:model)"}
                </option>
                <option value="white-edges">Λεύκανση φόντου από τις άκρες</option>
                <option value="none">Χωρίς αλλαγή φόντου</option>
                <option value="external" disabled={!externalBg}>
                  {externalBg ? "Εξωτερική αφαίρεση φόντου (rembg)" : "Εξωτερική αφαίρεση φόντου — δεν έχει ρυθμιστεί"}
                </option>
              </select>
            </label>
            <label className="text-xs">
              Ανοχή χρώματος: {opts.tolerance}
              <input
                type="range"
                min={0}
                max={120}
                value={opts.tolerance}
                disabled={locked || opts.background !== "white-edges"}
                onChange={(e) => setOpts({ ...opts, tolerance: Number(e.target.value) })}
                className="w-full"
              />
            </label>
            <label className="text-xs">
              Περιθώριο: {opts.padding}%
              <input
                type="range"
                min={0}
                max={30}
                value={opts.padding}
                disabled={locked}
                onChange={(e) => setOpts({ ...opts, padding: Number(e.target.value) })}
                className="w-full"
              />
            </label>
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={opts.trim} disabled={locked} onChange={(e) => setOpts({ ...opts, trim: e.target.checked })} />
              Περικοπή λευκών άκρων (trim)
            </label>
          </div>
          <button className="btn" disabled={locked || pending} onClick={reprocess}>
            {pending ? "Επεξεργασία…" : "Εφαρμογή ρυθμίσεων"}
          </button>
          {img.notes.length > 0 && (
            <ul className="muted list-disc pl-4 text-xs">
              {img.notes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          )}
          {error && <Notice tone="error">{error}</Notice>}
        </div>
      </div>
    </div>
  );
}
