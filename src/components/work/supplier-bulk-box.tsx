"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { autoSupplierAction, parkPricelessAction, type AutoSupplierOutcome } from "@/app/actions/work";
import { Notice } from "@/components/ui";
import type { QueueRow } from "@/lib/work/repository";

/** pause between products, so the supplier's site is not hammered */
const PAUSE_MS = 1200;

type Done = AutoSupplierOutcome & { code: string };

/**
 * Per catalogue: «Φόρτωση από προμηθευτή» for every open product that has no supplier page yet.
 * One product at a time (read-only search + page load, the same as the manual «Αναζήτηση»), with
 * progress and «Διακοπή». Unclear matches are left for the user, listed at the end.
 */
export function SupplierBulkBox({ rows }: { rows: QueueRow[] }) {
  const router = useRouter();
  const todo = rows.filter((r) => r.sendStatus !== "sent" && r.sendStatus !== "sending" && !r.hasSupplierPage);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ at: number; of: number } | null>(null);
  const [done, setDone] = useState<Done[] | null>(null);
  const [stopNote, setStopNote] = useState<string | null>(null);
  const [parked, setParked] = useState<{ itemId: number; code: string }[] | null>(null);
  const [parkError, setParkError] = useState<string | null>(null);
  const [parking, setParking] = useState(false);
  const stop = useRef(false);
  // loaded earlier (by hand or by a previous run) but no price anywhere
  const priceless = rows.filter((r) => r.noPrice);

  if (todo.length === 0 && !done && priceless.length === 0 && !parked) return null;

  /** products without a price leave the queue («Αργότερα» in their catalogue, «Επαναφορά» from there) */
  const park = async (ids: number[]) => {
    if (!ids.length) return;
    setParking(true);
    const res = await parkPricelessAction(ids);
    setParking(false);
    if (res.ok) setParked((p) => [...(p ?? []), ...res.data.parked]);
    else setParkError(res.error);
  };

  const run = async () => {
    const list = todo.map((r) => ({ id: r.itemId, code: r.code }));
    stop.current = false;
    setRunning(true);
    setDone([]);
    setStopNote(null);
    setParked(null);
    setParkError(null);
    const out: Done[] = [];
    let errorsInRow = 0;
    for (let i = 0; i < list.length; i++) {
      if (stop.current) {
        setStopNote("Διακόπηκε από εσένα.");
        break;
      }
      setProgress({ at: i + 1, of: list.length });
      const res = await autoSupplierAction(list[i].id);
      const o: Done = res.ok ? { ...res.data, code: list[i].code } : { itemId: list[i].id, status: "error", error: res.error, code: list[i].code };
      out.push(o);
      setDone([...out]);
      if (o.loginError) {
        setStopNote(`Η σύνδεση στο site του προμηθευτή απέτυχε (${o.loginError}) — σταμάτησα, γιατί χωρίς σύνδεση δεν φαίνονται τιμές.`);
        break;
      }
      errorsInRow = o.status === "error" ? errorsInRow + 1 : 0;
      if (errorsInRow >= 3) {
        setStopNote("Τρία σφάλματα στη σειρά — σταμάτησα. Δοκίμασε την αναζήτηση σε ένα προϊόν για να δεις τι φταίει.");
        break;
      }
      if (i < list.length - 1 && o.status !== "skip") await new Promise((r) => setTimeout(r, PAUSE_MS));
    }
    // loaded, but the supplier page shows no price → out of the queue right away
    await park(out.filter((o) => o.status === "loaded" && !o.price && !o.loginError).map((o) => o.itemId));
    setRunning(false);
    setProgress(null);
    router.refresh();
  };

  const by = (s: AutoSupplierOutcome["status"]) => (done ?? []).filter((d) => d.status === s);
  const loaded = by("loaded");
  const unclear = [...by("choose"), ...by("none"), ...by("error")];
  const guessed = loaded.filter((d) => !d.exact);
  const noPrice = loaded.filter((d) => !d.price);

  return (
    <div className="border-b border-line">
      <div className="flex flex-wrap items-center gap-3 px-5 py-2.5">
        <div className="min-w-0 flex-1 text-sm">
          {running && progress ? (
            <>
              Φόρτωση από τον προμηθευτή… <b className="tabular-nums">{progress.at}</b> / {progress.of}
              <div className="mt-1.5 h-1.5 w-full max-w-md overflow-hidden rounded-full bg-black/5 dark:bg-white/10">
                <div className="h-full bg-blue-500 transition-all" style={{ width: `${(progress.at / progress.of) * 100}%` }} />
              </div>
            </>
          ) : todo.length > 0 ? (
            <>
              <b>{todo.length}</b> προϊόντα χωρίς σελίδα προμηθευτή{" "}
              <span className="muted">— εικόνες, περιγραφή και τιμή από το site του, ένα-ένα (μόνο ανάγνωση)</span>
            </>
          ) : (
            <span className="muted">Όλα τα ανοιχτά προϊόντα έχουν σελίδα προμηθευτή — όσα δεν έχουν τιμή βγαίνουν από την ουρά.</span>
          )}
        </div>
        {running ? (
          <button className="btn h-9 text-xs" onClick={() => (stop.current = true)}>
            Διακοπή
          </button>
        ) : (
          todo.length > 0 && (
            <button className="btn-primary h-9 text-xs" onClick={run}>
              Φόρτωση από προμηθευτή ({todo.length})
            </button>
          )
        )}
      </div>
      {done && done.length > 0 && !running && (
        <div className="space-y-2 px-5 pb-3 text-sm">
          {stopNote && <Notice tone="error">{stopNote}</Notice>}
          <Notice tone={unclear.length ? "info" : "ok"}>
            {loaded.length} φορτώθηκαν
            {loaded.length > 0 && <> ({loaded.length - noPrice.length} με τιμή)</>}
            {by("choose").length > 0 && <> · {by("choose").length} θέλουν επιλογή</>}
            {by("none").length > 0 && <> · {by("none").length} δεν βρέθηκαν</>}
            {by("error").length > 0 && <> · {by("error").length} σφάλματα</>}. Η τιμή μπαίνει μόνο όπου ο κατάλογος δεν έχει δική του, με τον κανόνα
            τιμολόγησης του προμηθευτή — έλεγξέ την πριν το «Έτοιμο». Οι εικόνες διαλέγονται ακόμα σε κάθε προϊόν.
          </Notice>
          {unclear.length > 0 && (
            <ItemList
              label="Θέλουν εσένα:"
              items={unclear.map((d) => ({
                ...d,
                note: d.status === "choose" ? "διάλεξε αποτέλεσμα" : d.status === "none" ? "δεν βρέθηκε" : d.error ?? "σφάλμα",
              }))}
            />
          )}
          {guessed.length > 0 && (
            <ItemList
              label="Φορτώθηκαν χωρίς να φαίνεται ο κωδικός στο αποτέλεσμα (ήταν το μόνο) — ρίξε μια ματιά:"
              items={guessed.map((d) => ({ ...d, note: "έλεγξε" }))}
            />
          )}
        </div>
      )}
      {!running && (priceless.length > 0 || parked || parkError) && (
        <div className="space-y-2 px-5 pb-3 text-sm">
          {parkError && <Notice tone="error">{parkError}</Notice>}
          {parked && parked.length > 0 && (
            <Notice tone="info">
              {parked.length} χωρίς τιμή βγήκαν από την ουρά ({parked.map((p) => p.code).join(", ")}). Είναι στα{" "}
              <Link href={`/scans/${rows[0]?.scanId}?tab=parked`} className="underline">
                «Παραμερισμένα» του καταλόγου
              </Link>{" "}
              — «Επαναφορά» από εκεί, αν βρεις τιμή.
            </Notice>
          )}
          {priceless.length > 0 && (
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1 text-xs">
                <span className="muted">Χωρίς τιμή (ούτε στον κατάλογο ούτε στο site του προμηθευτή):</span>{" "}
                {priceless.map((r, i) => (
                  <span key={r.itemId}>
                    {i > 0 && ", "}
                    <Link href={`/work/${r.itemId}`} className="font-mono underline decoration-dotted">
                      {r.code}
                    </Link>
                  </span>
                ))}
              </div>
              <button className="btn h-9 text-xs" disabled={parking} onClick={() => park(priceless.map((r) => r.itemId)).then(() => router.refresh())}>
                {parking ? "…" : `Έξω από την ουρά (${priceless.length})`}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ItemList({ label, items }: { label: string; items: { itemId: number; code: string; note: string }[] }) {
  return (
    <div className="text-xs">
      <span className="muted">{label}</span>{" "}
      {items.map((d, i) => (
        <span key={d.itemId}>
          {i > 0 && ", "}
          <Link href={`/work/${d.itemId}`} className="font-mono underline decoration-dotted" title={d.note}>
            {d.code}
          </Link>{" "}
          <span className="muted">({d.note})</span>
        </span>
      ))}
    </div>
  );
}
