"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/ui";
import { ActivationBox } from "./activation-box";
import { SendDialog } from "./send-dialog";
import { AiBulkBox } from "./ai-bulk-box";
import { SupplierBulkBox } from "./supplier-bulk-box";
import { TitleFixBox } from "./title-fix-box";
import type { QueueRow } from "@/lib/work/repository";

type View = "open" | "work" | "ready" | "error";
const isOpen = (r: QueueRow) => r.sendStatus !== "sent";
const VIEWS: { key: View; label: string; test: (r: QueueRow) => boolean }[] = [
  { key: "open", label: "Όλα ανοιχτά", test: isOpen },
  { key: "work", label: "Θέλουν δουλειά", test: (r) => isOpen(r) && !r.ready && r.sendStatus !== "error" && r.sendStatus !== "sending" },
  { key: "ready", label: "Έτοιμα", test: (r) => isOpen(r) && r.ready && r.sendStatus !== "error" },
  { key: "error", label: "Σφάλματα", test: (r) => r.sendStatus === "error" || r.priceCheck?.level === "error" },
];

/** The first unfinished step of an open item («→ Εικόνες»). */
function nextStepLabel(r: QueueRow): string {
  if (r.sendStatus === "error") return "Ξανά αποστολή";
  if (r.ready) return "Έτοιμο για αποστολή";
  if (!r.hasSupplierPage) return "→ Προμηθευτής";
  if (r.imagesApproved === 0) return "→ Εικόνες";
  if (!r.hasAi) return "→ Κείμενα";
  return "→ Έλεγχος & «Έτοιμο»";
}

function GroupBar({ rows }: { rows: QueueRow[] }) {
  const sent = rows.filter((r) => r.sendStatus === "sent").length;
  const ready = rows.filter((r) => isOpen(r) && r.ready).length;
  const work = rows.length - sent - ready;
  const total = rows.length || 1;
  return (
    <div className="mt-2 flex h-1.5 w-full max-w-md overflow-hidden rounded-full bg-black/5 dark:bg-white/10" title={`${sent} στάλθηκαν · ${ready} έτοιμα · ${work} σε επεξεργασία`}>
      <div className="bg-emerald-500" style={{ width: `${(sent / total) * 100}%` }} />
      <div className="bg-blue-500" style={{ width: `${(ready / total) * 100}%` }} />
      <div className="bg-amber-400" style={{ width: `${(work / total) * 100}%` }} />
    </div>
  );
}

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
  const [sending, setSending] = useState(false);
  const [view, setView] = useState<View>("open");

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
        <button
          className="btn-primary ml-auto"
          disabled={ready.length === 0}
          onClick={() => setSending(true)}
        >
          Αποστολή έτοιμων ({ready.length})…
        </button>
      </div>
      <div className="flex flex-wrap gap-1 rounded-xl border border-line bg-surface p-0.5 text-sm w-fit" role="tablist" aria-label="Φίλτρο κατάστασης">
        {VIEWS.map((v) => {
          const n = rows.filter(v.test).length;
          if (v.key === "error" && n === 0) return null;
          return (
            <button
              key={v.key}
              role="tab"
              aria-selected={view === v.key}
              onClick={() => setView(v.key)}
              className={`rounded-lg px-3 py-1.5 ${view === v.key ? "bg-primary-soft font-medium text-primary-text" : "muted hover:text-foreground"} ${v.key === "error" && view !== v.key ? "text-red-600" : ""}`}
            >
              {v.label} <span className="tabular-nums opacity-70">{n}</span>
            </button>
          );
        })}
      </div>
      {sending && (
        <SendDialog
          rows={pending}
          scopeLabel={current ? current.file : groups.length > 1 ? "όλοι οι κατάλογοι" : null}
          onClose={() => setSending(false)}
        />
      )}
      {shown.map((g) => {
        const test = VIEWS.find((v) => v.key === view)!.test;
        const visible = g.rows.filter(test);
        const openN = openCount(g);
        if (visible.length === 0 && openN > 0 && !g.rows.some((r) => r.sendStatus === "sent")) return null;
        return (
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
              <GroupBar rows={g.rows} />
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
          <SupplierBulkBox rows={g.rows} />
          <AiBulkBox rows={g.rows} />
          <TitleFixBox rows={g.rows} />
          {visible.length === 0 ? (
            <div className="muted px-5 py-4 text-sm">
              {openN === 0 ? "✓ Όλα τα προϊόντα αυτού του καταλόγου στάλθηκαν." : "Κανένα προϊόν σε αυτό το φίλτρο."}
            </div>
          ) : (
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
                {visible.map((r) => {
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
                        <div className="truncate" title={r.name && r.name !== r.title ? `Κατάλογος: ${r.title}` : undefined}>
                          {r.name || r.title || <span className="muted">—</span>}
                          {r.titleFix && (
                            <span className="ml-1.5 text-xs text-amber-600" title="Ο τίτλος δεν ακολουθεί τη μορφή του e-shop">
                              ⚠ τίτλος
                            </span>
                          )}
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
                          <span className={`ml-1 text-xs whitespace-nowrap ${r.ready ? "font-medium text-blue-600" : "muted"}`}>{nextStepLabel(r)}</span>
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
          )}
          <ActivationBox rows={g.rows} />
        </section>
        );
      })}
    </div>
  );
}
