"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { creditStatusAction } from "@/app/actions/credit";
import { generateAiAction } from "@/app/actions/work";
import { Notice } from "@/components/ui";
import { CREDIT_EVENT } from "@/components/shell/credit-meter";
import type { QueueRow } from "@/lib/work/repository";

type Done = { itemId: number; code: string; ok: boolean; usd: number | null; cached: boolean; error?: string };

/**
 * Per catalogue: «Δημιουργία με AI» for every open product that has its supplier page but no AI text
 * yet — one after the other, so the category list stays in the prompt cache and only the first product
 * pays to write it. Same action as the button on the product page (fills untouched fields only).
 */
export function AiBulkBox({ rows }: { rows: QueueRow[] }) {
  const router = useRouter();
  const todo = rows.filter((r) => r.sendStatus !== "sent" && r.sendStatus !== "sending" && r.hasSupplierPage && !r.hasAi && !r.ready);
  const noImage = todo.filter((r) => r.imagesApproved === 0).length;
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ at: number; of: number } | null>(null);
  const [done, setDone] = useState<Done[] | null>(null);
  const [stopNote, setStopNote] = useState<string | null>(null);
  const stop = useRef(false);

  if (todo.length === 0 && !done) return null;

  const run = async () => {
    // not enough credit left for the whole catalogue → say so before spending
    const meter = await creditStatusAction();
    const c = meter.ok ? meter.data[meter.data.wallet] : null;
    const who = meter.ok && meter.data.wallet === "vertex" ? "Google Cloud" : "Anthropic";
    if (c && c.productsLeft != null && c.remaining != null && c.productsLeft < todo.length) {
      const msg =
        `Το υπόλοιπο ${who} (~$${c.remaining!.toFixed(2)}) φτάνει για περίπου ${c.productsLeft} προϊόντα, όχι για ${todo.length}. ` +
        "Αν τελειώσει στη μέση, τα υπόλοιπα θα αποτύχουν. Συνέχεια;";
      if (!confirm(msg)) return;
    }
    if (
      noImage > 0 &&
      !confirm(`${noImage} από τα ${todo.length} δεν έχουν εγκεκριμένη εικόνα — το AI θα γράψει χωρίς να δει φωτογραφία. Συνέχεια;`)
    )
      return;
    const list = todo.map((r) => ({ id: r.itemId, code: r.code }));
    stop.current = false;
    setRunning(true);
    setDone([]);
    setStopNote(null);
    const out: Done[] = [];
    let errorsInRow = 0;
    for (let i = 0; i < list.length; i++) {
      if (stop.current) {
        setStopNote("Διακόπηκε από εσένα.");
        break;
      }
      setProgress({ at: i + 1, of: list.length });
      const res = await generateAiAction(list[i].id);
      window.dispatchEvent(new Event(CREDIT_EVENT));
      const u = res.ok ? res.data.ai.usage : undefined;
      out.push(
        res.ok
          ? { itemId: list[i].id, code: list[i].code, ok: true, usd: u?.usd ?? null, cached: (u?.cacheRead ?? 0) > 0 }
          : { itemId: list[i].id, code: list[i].code, ok: false, usd: null, cached: false, error: res.error },
      );
      setDone([...out]);
      errorsInRow = res.ok ? 0 : errorsInRow + 1;
      if (errorsInRow >= 2) {
        setStopNote(`Δύο σφάλματα στη σειρά — σταμάτησα: ${res.ok ? "" : res.error}`);
        break;
      }
    }
    setRunning(false);
    setProgress(null);
    router.refresh();
  };

  const ok = (done ?? []).filter((d) => d.ok);
  const failed = (done ?? []).filter((d) => !d.ok);
  const total = ok.reduce((s, d) => s + (d.usd ?? 0), 0);
  const priced = ok.filter((d) => d.usd != null);

  return (
    <div className="border-b border-line">
      <div className="flex flex-wrap items-center gap-3 px-5 py-2.5">
        <div className="min-w-0 flex-1 text-sm">
          {running && progress ? (
            <>
              Το AI γράφει… <b className="tabular-nums">{progress.at}</b> / {progress.of}
              <div className="mt-1.5 h-1.5 w-full max-w-md overflow-hidden rounded-full bg-black/5 dark:bg-white/10">
                <div className="h-full bg-violet-500 transition-all" style={{ width: `${(progress.at / progress.of) * 100}%` }} />
              </div>
            </>
          ) : todo.length > 0 ? (
            <>
              <b>{todo.length}</b> προϊόντα χωρίς κείμενα AI{" "}
              <span className="muted">— όλα μαζί στη σειρά, φθηνότερα από ένα-ένα (η λίστα κατηγοριών πληρώνεται μία φορά)</span>
            </>
          ) : (
            <span className="muted">Όλα τα προϊόντα με σελίδα προμηθευτή έχουν κείμενα AI.</span>
          )}
        </div>
        {running ? (
          <button className="btn h-9 text-xs" onClick={() => (stop.current = true)}>
            Διακοπή
          </button>
        ) : (
          todo.length > 0 && (
            <button className="btn-primary h-9 text-xs" onClick={run}>
              ✦ AI για όλα ({todo.length})
            </button>
          )
        )}
      </div>
      {done && done.length > 0 && !running && (
        <div className="space-y-2 px-5 pb-3 text-sm">
          {stopNote && <Notice tone="error">{stopNote}</Notice>}
          <Notice tone={failed.length ? "info" : "ok"}>
            {ok.length} προϊόντα πήραν κείμενα
            {priced.length > 0 && (
              <>
                {" "}
                · κόστος <b className="tabular-nums">${total.toFixed(2)}</b> (μέσος όρος ${(total / priced.length).toFixed(3)} ανά προϊόν,{" "}
                {ok.filter((d) => d.cached).length} με τις κατηγορίες από cache)
              </>
            )}
            {failed.length > 0 && <> · {failed.length} απέτυχαν</>}. Έλεγξε τίτλο, περιγραφή και κατηγορία σε κάθε προϊόν πριν το «Έτοιμο».
          </Notice>
          {failed.length > 0 && (
            <div className="text-xs">
              <span className="muted">Απέτυχαν:</span>{" "}
              {failed.map((d, i) => (
                <span key={d.itemId}>
                  {i > 0 && ", "}
                  <Link href={`/work/${d.itemId}`} className="font-mono underline decoration-dotted" title={d.error}>
                    {d.code}
                  </Link>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
