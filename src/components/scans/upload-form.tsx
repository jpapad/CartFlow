"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Notice } from "@/components/ui";

type SupplierOption = { id: string; name: string; hasPattern: boolean };
type Phase = { kind: "idle" } | { kind: "uploading"; pct: number } | { kind: "processing" } | { kind: "opening" };

const UPLOAD_TIMEOUT_MS = 15 * 60 * 1000;

const isPdf = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);

export function UploadForm({ suppliers, initialFile = null, bare = false }: { suppliers: SupplierOption[]; initialFile?: File | null; bare?: boolean }) {
  const router = useRouter();
  const [supplier, setSupplier] = useState(suppliers[0]?.id ?? "");
  const [file, setFile] = useState<File | null>(initialFile);
  const [over, setOver] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const xhrRef = useRef<XMLHttpRequest | null>(null);

  const busy = phase.kind !== "idle";

  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [busy]);

  const fail = (msg: string) => {
    xhrRef.current = null;
    setPhase({ kind: "idle" });
    setStartedAt(null);
    setError(msg);
  };

  const upload = () => {
    if (!file || !supplier) return;
    setError(null);
    setStartedAt(Date.now());
    setNow(Date.now());
    setPhase({ kind: "uploading", pct: 0 });

    // XMLHttpRequest (not fetch) to get upload progress for large catalogues.
    const xhr = new XMLHttpRequest();
    xhrRef.current = xhr;
    xhr.open("POST", `/api/pdf-upload?supplier=${encodeURIComponent(supplier)}&name=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader("Content-Type", "application/pdf");
    xhr.timeout = UPLOAD_TIMEOUT_MS;
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const pct = Math.round((e.loaded / e.total) * 100);
      setPhase(pct >= 100 ? { kind: "processing" } : { kind: "uploading", pct });
    };
    xhr.upload.onload = () => setPhase({ kind: "processing" });
    xhr.onload = () => {
      let body: { scanId?: string; error?: string } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status === 200 && body.scanId) {
        setPhase({ kind: "opening" });
        router.push(`/scans/${body.scanId}`);
      } else {
        fail(body.error ?? `Σφάλμα ανεβάσματος (HTTP ${xhr.status}). ${xhr.responseText.slice(0, 200)}`);
      }
    };
    xhr.onerror = () => fail("Η σύνδεση με την εφαρμογή διακόπηκε (μήπως σταμάτησε το npm run dev;).");
    xhr.ontimeout = () => fail("Δεν ήρθε απάντηση μέσα σε 15 λεπτά — δοκίμασε ξανά.");
    xhr.onabort = () => fail("Το ανέβασμα ακυρώθηκε.");
    xhr.send(file);
  };

  const elapsed = startedAt ? Math.max(0, Math.round((now - startedAt) / 1000)) : 0;
  const sel = suppliers.find((s) => s.id === supplier);
  const pct = phase.kind === "uploading" ? phase.pct : 100;

  const pick = (f: File | null | undefined) => {
    if (!f) return;
    if (!isPdf(f)) return setError("Μόνο αρχεία PDF.");
    setError(null);
    setFile(f);
  };

  return (
    <div className={bare ? "space-y-4" : "card max-w-2xl space-y-4"}>
      <div>
        <label className="label">Προμηθευτής του καταλόγου</label>
        <select className="input" value={supplier} disabled={busy} onChange={(e) => setSupplier(e.target.value)}>
          {suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        {sel && !sel.hasPattern && (
          <p className="muted mt-1 text-xs">
            Ο προμηθευτής δεν έχει μοτίβο κωδικού· θα χρησιμοποιηθεί γενικό μοτίβο που θα μπορείς να προσαρμόσεις.
          </p>
        )}
      </div>
      <div>
        <label className="label">Αρχείο PDF (με επιλέξιμο κείμενο)</label>
        <label
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            if (!busy) pick(e.dataTransfer.files?.[0]);
          }}
          className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border-2 border-dashed p-6 text-center text-sm transition ${
            over ? "border-primary bg-primary-soft" : file ? "border-emerald-500/50 bg-emerald-500/5" : "border-line hover:border-primary"
          } ${busy ? "pointer-events-none opacity-60" : ""}`}
        >
          <input type="file" accept="application/pdf,.pdf" className="sr-only" disabled={busy} onChange={(e) => pick(e.target.files?.[0])} />
          {file ? (
            <>
              <span className="font-medium">📄 {file.name}</span>
              <span className="muted text-xs">{(file.size / 1024 / 1024).toFixed(1)} MB · κλικ ή σύρε άλλο για αλλαγή</span>
            </>
          ) : (
            <>
              <span className="font-medium">Σύρε εδώ το PDF</span>
              <span className="muted text-xs">ή κάνε κλικ για επιλογή αρχείου</span>
            </>
          )}
        </label>
      </div>

      {busy && (
        <div>
          <div className="h-2 overflow-hidden rounded bg-black/10 dark:bg-white/10">
            <div
              className={`h-full bg-blue-600 transition-all ${phase.kind !== "uploading" ? "animate-pulse" : ""}`}
              style={{ width: `${pct}%` }}
            />
          </div>
          <p className="muted mt-1 text-xs">
            {phase.kind === "uploading" && `Ανέβασμα ${phase.pct}%`}
            {phase.kind === "processing" && "Το αρχείο ανέβηκε — ο server μετρά τις σελίδες του PDF…"}
            {phase.kind === "opening" && "Έτοιμο — άνοιγμα σάρωσης…"} · {elapsed}s
          </p>
        </div>
      )}

      {error && <Notice tone="error">{error}</Notice>}

      <div className="flex gap-2">
        <button className="btn-primary" disabled={!file || !supplier || busy} onClick={upload}>
          Ανέβασμα & συνέχεια
        </button>
        {busy && phase.kind !== "opening" && (
          <button className="btn" onClick={() => xhrRef.current?.abort()}>
            Ακύρωση
          </button>
        )}
      </div>
      <p className="muted text-xs">Το PDF αποθηκεύεται μόνο τοπικά (φάκελος data/uploads). Δεν στέλνεται πουθενά.</p>
    </div>
  );
}
