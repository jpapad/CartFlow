"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { sendAction } from "@/app/actions/work";
import { Badge, Notice } from "@/components/ui";
import { ActivationBox } from "./activation-box";
import type { QueueRow } from "@/lib/work/repository";

type Log = { code: string; ok: boolean; text: string };

type Group = {
  scanId: string;
  file: string;
  supplier: string;
  rows: QueueRow[];
};

/** Queue grouped by catalogue (PDF). `scan` = the catalogue shown alone (from ?scan=…), or null for all. */
export function QueueTable({
  rows: allRows,
  scan,
}: {
  rows: QueueRow[];
  scan: string | null;
}) {
  const router = useRouter();
  const [batch, setBatch] = useState(5);
  const [dryRun, setDryRun] = useState(true);
  const [running, setRunning] = useState(false);
  const [log, setLog] = useState<Log[]>([]);
  const stopRef = useRef(false);

  const groups: Group[] = [];
  for (const r of allRows) {
    let g = groups.find((x) => x.scanId === r.scanId);
    if (!g)
      groups.push(
        (g = {
          scanId: r.scanId,
          file: r.scanFile,
          supplier: r.supplierId,
          rows: [],
        }),
      );
    g.rows.push(r);
  }
  const current = groups.find((g) => g.scanId === scan) ?? null;
  const rows = current ? current.rows : allRows;
  const shown = current ? [current] : groups;
  const openCount = (g: Group) =>
    g.rows.filter((r) => r.sendStatus !== "sent").length;

  const pending = rows.filter(
    (r) => r.ready && (r.sendStatus === "none" || r.sendStatus === "error"),
  );
  // A price that fails the check never goes into a batch.
  const ready = pending.filter((r) => r.priceCheck?.level !== "error");
  const badPrice = pending.filter((r) => r.priceCheck?.level === "error");

  const run = async () => {
    const todo = ready.slice(0, batch);
    if (todo.length === 0) return;
    const doubtful = todo.filter((r) => r.priceCheck?.level === "warn");
    if (
      !dryRun &&
      doubtful.length > 0 &&
      !confirm(
        `Έλεγχος τιμών: ${doubtful.length} από τα ${todo.length} θέλουν προσοχή:\n\n` +
          doubtful
            .map((r) => `• ${r.code}: ${r.priceCheck!.notes.map((n) => n.text).join(" / ")}`)
            .join("\n") +
          "\n\nΕίναι σωστές οι τιμές και συνεχίζω;",
      )
    )
      return;
    if (
      !dryRun &&
      !confirm(
        `Δημιουργία ${todo.length} ΝΕΩΝ προϊόντων στο OpenCart (ανενεργά, status=0)${current ? ` από τον κατάλογο «${current.file}»` : ""};`,
      )
    )
      return;
    stopRef.current = false;
    setRunning(true);
    setLog([]);
    for (const r of todo) {
      if (stopRef.current) break;
      const res = await sendAction(r.itemId, dryRun);
      const entry: Log = !res.ok
        ? { code: r.code, ok: false, text: res.error }
        : res.data.ok
          ? {
              code: r.code,
              ok: true,
              text: res.data.dryRun
                ? "Dry-run OK (δεν γράφτηκε τίποτα)"
                : `Δημιουργήθηκε product_id ${res.data.productId}`,
            }
          : { code: r.code, ok: false, text: res.data.error };
      setLog((l) => [...l, entry]);
      // On a real run, stop at the first failure so nothing unexpected piles up.
      if (!dryRun && !entry.ok) break;
    }
    setRunning(false);
    router.refresh();
  };

  const status = (r: QueueRow) => {
    if (r.sendStatus === "sent")
      return (
        <Badge tone="ok" dot>
          Στάλθηκε · #{r.ocProductId}
          {r.ocActive ? " · ενεργό" : " · ανενεργό"}
        </Badge>
      );
    if (r.sendStatus === "sending")
      return (
        <Badge tone="info" dot>
          Αποστολή…
        </Badge>
      );
    if (r.sendStatus === "error")
      return (
        <Badge tone="error" dot>
          Σφάλμα
        </Badge>
      );
    if (r.ocStatus === "unchecked")
      return (
        <Badge tone="warn" dot>
          {r.ready ? "Έτοιμο · " : ""}χωρίς έλεγχο e-shop
        </Badge>
      );
    if (r.ready)
      return (
        <Badge tone="info" dot>
          Έτοιμο
        </Badge>
      );
    return <Badge dot>Σε εξέλιξη</Badge>;
  };

  const priceCell = (r: QueueRow) => {
    const c = r.priceCheck;
    if (!c) return <span className="muted">—</span>;
    const tip = [
      ...c.refs.map((x) => `${x.label}: ${x.amount.toFixed(2)} → κανόνας ${x.gross.toFixed(2)} €`),
      ...c.notes.map((n) => `${n.level === "error" ? "✗" : "⚠"} ${n.text}`),
    ].join("\n");
    const tone =
      c.level === "error" ? "text-red-600" : c.level === "warn" ? "text-amber-600" : "text-emerald-600";
    return (
      <span className="flex items-center gap-1.5 text-sm tabular-nums" title={tip || "Η τιμή συμφωνεί με τον κανόνα"}>
        {c.final != null ? `${c.final.toFixed(2).replace(".", ",")} €` : "—"}
        <span className={`font-semibold ${tone}`} aria-label={c.level}>
          {c.level === "error" ? "✗" : c.level === "warn" ? "⚠" : "✓"}
        </span>
      </span>
    );
  };

  const chip = (
    href: string,
    on: boolean,
    label: string,
    n: number,
    title?: string,
  ) => (
    <Link
      key={href}
      href={href}
      title={title}
      aria-current={on ? "page" : undefined}
      className={`flex max-w-xs items-center gap-2 rounded-xl border px-3 py-2 text-sm transition ${on ? "border-primary bg-primary-soft font-semibold text-primary-text" : "border-line bg-surface hover:border-line-strong"}`}
    >
      <span className="truncate">{label}</span>
      <span className="shrink-0 rounded-full bg-black/[0.06] px-1.5 text-[11px] tabular-nums dark:bg-white/10">
        {n}
      </span>
    </Link>
  );

  return (
    <div className="space-y-4">
      {groups.length > 1 && (
        <nav aria-label="Κατάλογοι" className="flex flex-wrap gap-2">
          {chip(
            "/work",
            !current,
            "Όλοι οι κατάλογοι",
            allRows.filter((r) => r.sendStatus !== "sent").length,
          )}
          {groups.map((g) =>
            chip(
              `/work?scan=${g.scanId}`,
              current?.scanId === g.scanId,
              g.file.replace(/\.pdf$/i, ""),
              openCount(g),
              `${g.file} · ${g.supplier}`,
            ),
          )}
        </nav>
      )}
      <div className="card flex flex-wrap items-center gap-3">
        <span className="flex items-center gap-2 text-sm">
          <span className="text-2xl font-semibold tabular-nums">
            {ready.length}
          </span>
          <span className="muted">
            έτοιμα για αποστολή
            {current
              ? " σε αυτόν τον κατάλογο"
              : groups.length > 1
                ? " (όλοι οι κατάλογοι)"
                : ""}
          </span>
        </span>
        {badPrice.length > 0 && (
          <span
            className="text-sm text-red-600"
            title={badPrice
              .map((r) => `${r.code}: ${r.priceCheck!.notes.map((n) => n.text).join(" / ")}`)
              .join("\n")}
          >
            + {badPrice.length} με λάθος τιμή (δεν στέλνονται)
          </span>
        )}
        <span className="mx-2 hidden h-8 w-px bg-[var(--border)] sm:block" />
        <label className="flex items-center gap-1 text-sm">
          Παρτίδα
          <select
            className="input w-20"
            value={batch}
            onChange={(e) => setBatch(Number(e.target.value))}
            disabled={running}
          >
            {[1, 3, 5, 10].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1 text-sm">
          <input
            type="checkbox"
            checked={dryRun}
            onChange={(e) => setDryRun(e.target.checked)}
            disabled={running}
          />
          Dry-run (έλεγχος χωρίς εγγραφή)
        </label>
        <button
          className={dryRun ? "btn" : "btn-primary"}
          disabled={running || ready.length === 0}
          onClick={run}
        >
          {running
            ? "Εκτέλεση…"
            : dryRun
              ? "Δοκιμή παρτίδας"
              : "Δημιουργία παρτίδας στο OpenCart"}
        </button>
        {running && (
          <button className="btn" onClick={() => (stopRef.current = true)}>
            Διακοπή μετά το τρέχον
          </button>
        )}
      </div>
      {log.length > 0 && (
        <Notice tone={log.every((l) => l.ok) ? "ok" : "warn"}>
          <ul className="space-y-0.5">
            {log.map((l, i) => (
              <li key={i}>
                <span className="font-mono">{l.code}</span> — {l.ok ? "✓" : "✗"}{" "}
                {l.text}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {shown.map((g) => (
        <section key={g.scanId} className="card overflow-hidden p-0">
          <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-5 py-3">
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold">{g.file}</div>
              <div className="text-xs muted">
                {g.supplier} · {openCount(g)} ανοιχτά ·{" "}
                {
                  g.rows.filter((r) => r.ready && r.sendStatus !== "sent")
                    .length
                }{" "}
                έτοιμα · {g.rows.filter((r) => r.sendStatus === "sent").length}{" "}
                στάλθηκαν
              </div>
            </div>
            <Link href={`/scans/${g.scanId}`} className="btn h-9 text-xs">
              Κατάλογος
            </Link>
            {!current && groups.length > 1 && (
              <Link href={`/work?scan=${g.scanId}`} className="btn h-9 text-xs">
                Μόνο αυτός
              </Link>
            )}
          </header>
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th className="pl-5">Κωδικός</th>
                  <th>Προϊόν</th>
                  <th>Πρόοδος</th>
                  <th>Τιμή</th>
                  <th>Κατάσταση</th>
                  <th className="pr-5" />
                </tr>
              </thead>
              <tbody>
                {g.rows.map((r) => {
                  const steps = [
                    { on: r.hasSupplierPage, label: "Προμηθευτής" },
                    {
                      on: r.imagesApproved > 0,
                      label: `Εικόνες (${r.imagesApproved})`,
                    },
                    { on: r.hasAi || r.ready, label: "Κείμενα" },
                    { on: r.sendStatus === "sent", label: "Στάλθηκε" },
                  ];
                  return (
                    <tr
                      key={r.itemId}
                      onClick={() => router.push(`/work/${r.itemId}`)}
                      className={`cursor-pointer ${r.sendStatus === "sent" ? "opacity-60" : ""}`}
                    >
                      <td className="pl-5 font-mono font-medium whitespace-nowrap">
                        {r.code}
                      </td>
                      <td className="max-w-md">
                        <div className="truncate">
                          {r.title || <span className="muted">—</span>}
                        </div>
                      </td>
                      <td>
                        <div
                          className="flex items-center gap-1.5"
                          title={steps
                            .map((s) => `${s.on ? "✓" : "·"} ${s.label}`)
                            .join("\n")}
                        >
                          {steps.map((s, i) => (
                            <span
                              key={i}
                              className={`h-1.5 w-6 rounded-full ${s.on ? "bg-emerald-500" : "bg-black/10 dark:bg-white/10"}`}
                            />
                          ))}
                          <span className="muted ml-1 text-xs tabular-nums">
                            {steps.filter((s) => s.on).length}/4
                          </span>
                        </div>
                      </td>
                      <td className="whitespace-nowrap">{priceCell(r)}</td>
                      <td>
                        {status(r)}
                        {r.sendError && (
                          <div
                            className="mt-1 max-w-xs truncate text-xs text-red-600"
                            title={r.sendError}
                          >
                            {r.sendError}
                          </div>
                        )}
                      </td>
                      <td className="pr-5 text-right">
                        <Link
                          className="btn"
                          href={`/work/${r.itemId}`}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {r.sendStatus === "sent" ? "Προβολή" : "Άνοιγμα"}
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ActivationBox rows={g.rows} />
        </section>
      ))}
    </div>
  );
}
