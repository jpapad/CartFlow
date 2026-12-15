"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { sendAction } from "@/app/actions/work";
import type { QueueRow } from "@/lib/work/repository";

type Mode = "test" | "real";
type Phase = "review" | "running" | "done";
type RowState = { state: "wait" | "run" | "ok" | "fail" | "skip"; text?: string };

const eur = (n: number) => `${n.toFixed(2).replace(".", ",")} €`;

/**
 * Send dialog: review the ready products → run (test or real) with live progress → summary.
 * Real runs create NEW, DISABLED products one by one and stop at the first failure.
 */
export function SendDialog({ rows: initialRows, scopeLabel, onClose }: { rows: QueueRow[]; scopeLabel: string | null; onClose: () => void }) {
  const router = useRouter();
  // Frozen at opening: the page refreshes after a run and sent rows leave the queue, but stay listed here.
  const [rows] = useState(initialRows);
  const blocked = (r: QueueRow) => r.priceCheck?.level === "error";
  const sendable = rows.filter((r) => !blocked(r));
  const [picked, setPicked] = useState<Set<number>>(() => new Set(sendable.map((r) => r.itemId)));
  const [mode, setMode] = useState<Mode>("test");
  const [phase, setPhase] = useState<Phase>("review");
  const [result, setResult] = useState<Map<number, RowState>>(new Map());
  const [pricesOk, setPricesOk] = useState(false);
  const [ran, setRan] = useState<Mode>("test");
  const stopRef = useRef(false);

  const chosen = sendable.filter((r) => picked.has(r.itemId));
  const warned = chosen.filter((r) => r.priceCheck?.level === "warn");
  const needAck = mode === "real" && warned.length > 0 && !pricesOk;

  // Leaving the page during a run would stop it after the current product — warn first.
  useEffect(() => {
    if (phase !== "running") return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [phase]);

  const set = (id: number, s: RowState) => setResult((m) => new Map(m).set(id, s));

  const run = async (list: QueueRow[], m: Mode) => {
    stopRef.current = false;
    setRan(m);
    setPhase("running");
    setResult((old) => {
      const n = new Map(old);
      for (const r of list) n.set(r.itemId, { state: "wait" });
      return n;
    });
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (stopRef.current) {
        for (const x of list.slice(i)) set(x.itemId, { state: "skip", text: "Δεν στάλθηκε (διακοπή)" });
        break;
      }
      set(r.itemId, { state: "run" });
      const res = await sendAction(r.itemId, m === "test");
      const ok = res.ok && res.data.ok;
      const text = !res.ok
        ? res.error
        : !res.data.ok
          ? res.data.error
          : res.data.dryRun
            ? "Δοκιμή OK — δεν γράφτηκε τίποτα"
            : `Δημιουργήθηκε · #${res.data.productId}`;
      set(r.itemId, { state: ok ? "ok" : "fail", text });
      // Real run: stop at the first failure so nothing unexpected piles up.
      if (!ok && m === "real") {
        for (const x of list.slice(i + 1)) set(x.itemId, { state: "skip", text: "Δεν στάλθηκε (σταμάτησε στο σφάλμα)" });
        break;
      }
    }
    setPhase("done");
    router.refresh();
  };

  const order = phase === "review" ? sendable : sendable.filter((r) => result.has(r.itemId));
  const states = [...result.values()];
  const count = (s: RowState["state"]) => states.filter((x) => x.state === s).length;
  const total = states.length;
  const finished = count("ok") + count("fail") + count("skip");
  const leftAfterStop = order.filter((r) => result.get(r.itemId)?.state === "skip");

  const icon = (s?: RowState) => {
    switch (s?.state) {
      case "ok":
        return <span className="text-emerald-600">✓</span>;
      case "fail":
        return <span className="text-red-600">✗</span>;
      case "run":
        return <span className="inline-block size-3 animate-spin rounded-full border-2 border-primary border-t-transparent" />;
      case "skip":
        return <span className="muted">–</span>;
      default:
        return <span className="muted">·</span>;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 backdrop-blur-sm md:p-10"
      role="dialog"
      aria-modal="true"
      aria-labelledby="send-title"
    >
      <div className="card w-full max-w-4xl space-y-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 id="send-title" className="text-lg font-semibold">
              Αποστολή στο e-shop{scopeLabel ? ` · ${scopeLabel}` : ""}
            </h2>
            <p className="muted text-sm">
              {phase === "review"
                ? "Διάλεξε τι θα σταλεί. Δημιουργούνται μόνο ΝΕΑ προϊόντα, ανενεργά — κανένα υπάρχον δεν αγγίζεται."
                : phase === "running"
                  ? "Μην κλείσεις τη σελίδα μέχρι να τελειώσει."
                  : "Τέλος."}
            </p>
          </div>
          {phase !== "running" && (
            <button className="btn h-9" onClick={onClose} aria-label="Κλείσιμο">
              ✕
            </button>
          )}
        </div>

        {phase === "review" && (
          <div className="grid gap-2 sm:grid-cols-2">
            {(
              [
                ["test", "Δοκιμή (dry-run)", "Όλοι οι έλεγχοι στο e-shop, χωρίς να γραφτεί τίποτα."],
                ["real", "Κανονική αποστολή", "Δημιουργεί τα προϊόντα (ανενεργά). Σταματά στο πρώτο σφάλμα."],
              ] as const
            ).map(([m, title, text]) => (
              <label
                key={m}
                className={`flex cursor-pointer gap-3 rounded-xl border p-3 text-sm ${mode === m ? "border-primary bg-primary-soft" : "border-line"}`}
              >
                <input type="radio" name="send-mode" checked={mode === m} onChange={() => setMode(m)} className="mt-0.5" />
                <span>
                  <b>{title}</b>
                  <span className="muted block text-xs">{text}</span>
                </span>
              </label>
            ))}
          </div>
        )}

        {phase !== "review" && (
          <div>
            <div className="mb-1 flex justify-between text-sm">
              <span>
                {ran === "test" ? "Δοκιμή" : "Αποστολή"} · <b>{finished}</b> / {total}
              </span>
              <span className="muted">
                ✓ {count("ok")} · ✗ {count("fail")}
                {count("skip") ? ` · – ${count("skip")}` : ""}
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
              <div
                className={`h-full transition-all ${count("fail") ? "bg-amber-500" : "bg-emerald-500"}`}
                style={{ width: `${total ? (finished / total) * 100 : 0}%` }}
              />
            </div>
          </div>
        )}

        <div className="max-h-[50vh] overflow-auto rounded-xl border border-line">
          <table className="table">
            <thead>
              <tr>
                <th className="w-8">
                  {phase === "review" && (
                    <input
                      type="checkbox"
                      aria-label="Όλα"
                      checked={chosen.length === sendable.length && sendable.length > 0}
                      onChange={(e) => setPicked(e.target.checked ? new Set(sendable.map((r) => r.itemId)) : new Set())}
                    />
                  )}
                </th>
                <th>Κωδικός / τίτλος</th>
                <th className="text-right">Τιμή</th>
                <th className="text-right">Εικ.</th>
                <th>{phase === "review" ? "Έλεγχος" : "Αποτέλεσμα"}</th>
              </tr>
            </thead>
            <tbody>
              {order.map((r) => {
                const st = result.get(r.itemId);
                const c = r.priceCheck;
                return (
                  <tr key={r.itemId} className={phase === "review" && !picked.has(r.itemId) ? "opacity-50" : ""}>
                    <td>
                      {phase === "review" ? (
                        <input
                          type="checkbox"
                          aria-label={`Επιλογή ${r.code}`}
                          checked={picked.has(r.itemId)}
                          onChange={() =>
                            setPicked((s) => {
                              const n = new Set(s);
                              if (n.has(r.itemId)) n.delete(r.itemId);
                              else n.add(r.itemId);
                              return n;
                            })
                          }
                        />
                      ) : (
                        icon(st)
                      )}
                    </td>
                    <td className="max-w-md">
                      <div className="font-mono text-xs">{r.code}</div>
                      <div className="truncate text-sm">{r.name || r.title}</div>
                    </td>
                    <td className="text-right text-sm whitespace-nowrap tabular-nums">
                      {c?.final != null ? eur(c.final) : "—"}
                      {c?.level === "warn" && <span className="ml-1 text-amber-600">⚠</span>}
                    </td>
                    <td className={`text-right text-sm tabular-nums ${r.imagesApproved === 0 ? "text-amber-600" : ""}`}>
                      {r.imagesApproved}
                    </td>
                    <td className="max-w-xs text-xs">
                      {phase === "review" ? (
                        c?.level === "warn" ? (
                          <span className="text-amber-700 dark:text-amber-400">{c.notes.map((n) => n.text).join(" · ")}</span>
                        ) : r.imagesApproved === 0 ? (
                          <span className="text-amber-700 dark:text-amber-400">Χωρίς εικόνα</span>
                        ) : (
                          <span className="text-emerald-600">OK</span>
                        )
                      ) : (
                        <span className={st?.state === "fail" ? "text-red-600" : st?.state === "ok" ? "" : "muted"}>
                          {st?.state === "run" ? "Αποστολή…" : st?.state === "wait" ? "Σε αναμονή" : st?.text}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {phase === "review" && rows.length > sendable.length && (
          <p className="text-xs text-red-600">
            {rows.length - sendable.length} με λάθος τιμή δεν εμφανίζονται και δεν στέλνονται (
            {rows
              .filter(blocked)
              .map((r) => r.code)
              .join(", ")}
            ) — διόρθωσέ τα πρώτα.
          </p>
        )}

        {phase === "review" && mode === "real" && warned.length > 0 && (
          <label className="flex items-start gap-2 rounded-xl border border-amber-400/60 bg-amber-50 p-3 text-sm dark:bg-amber-500/10">
            <input type="checkbox" className="mt-0.5" checked={pricesOk} onChange={(e) => setPricesOk(e.target.checked)} />
            <span>
              Έλεγξα τις τιμές με ⚠ ({warned.length}) και είναι σωστές.
            </span>
          </label>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {phase === "review" && (
            <button
              className={mode === "real" ? "btn-primary" : "btn"}
              disabled={chosen.length === 0 || needAck}
              onClick={() => run(chosen, mode)}
            >
              {mode === "test" ? `Δοκιμή ${chosen.length} προϊόντων` : `Δημιουργία ${chosen.length} προϊόντων στο e-shop`}
            </button>
          )}
          {phase === "running" && (
            <button className="btn" onClick={() => (stopRef.current = true)}>
              Διακοπή μετά το τρέχον
            </button>
          )}
          {phase === "done" && ran === "test" && (
            <button
              className="btn-primary"
              onClick={() => {
                const okIds = new Set(order.filter((r) => result.get(r.itemId)?.state === "ok").map((r) => r.itemId));
                setPicked(okIds);
                setResult(new Map());
                setMode("real");
                setPricesOk(false);
                setPhase("review");
              }}
            >
              Συνέχεια σε κανονική αποστολή ({count("ok")})
            </button>
          )}
          {phase === "done" && ran === "real" && leftAfterStop.length > 0 && (
            <button className="btn" onClick={() => run(leftAfterStop, "real")}>
              Συνέχεια με τα υπόλοιπα ({leftAfterStop.length})
            </button>
          )}
          {phase === "done" && ran === "real" && count("ok") > 0 && (
            <a
              className="btn"
              target="_blank"
              rel="noopener"
              href={`/reports?items=${order.filter((r) => result.get(r.itemId)?.state === "ok").map((r) => r.itemId).join(",")}`}
            >
              Αναφορά (PDF)
            </a>
          )}
          {phase === "done" && ran === "real" && count("ok") > 0 && (
            <span className="muted text-sm">
              Τα {count("ok")} νέα προϊόντα είναι <b>ανενεργά</b> — ενεργοποίησέ τα από το κουτί «Στάλθηκαν» αφού τα δεις στο
              e-shop.
            </span>
          )}
          {phase === "done" && (
            <button className="btn ml-auto" onClick={onClose}>
              Κλείσιμο
            </button>
          )}
          {phase === "review" && (
            <button className="btn ml-auto" onClick={onClose}>
              Άκυρο
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
