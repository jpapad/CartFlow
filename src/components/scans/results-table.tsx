"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import {
  addManualItemAction,
  deleteItemAction,
  selectItemsAction,
  setDecisionAction,
  setOcCodeAction,
  setPriceOverrideAction,
  undoPriceChangeAction,
  updateTitleAction,
} from "@/app/actions/scans";
import { Badge, Notice } from "@/components/ui";
import { formatEur, formatPct } from "@/lib/pricing";
import type { ResultRow } from "@/lib/scans/results";
import type { TransformStep } from "@/lib/suppliers/schema";
import { applyTransform, buildSearchUrl } from "@/lib/suppliers/transform";
import { PriceConfirm } from "./price-confirm";

type Tab = "new" | "exists" | "diff" | "uncertain" | "parked" | "all";

const TABS: { id: Tab; label: string; hint: string }[] = [
  { id: "new", label: "Νέα", hint: "Δεν υπάρχουν στο e-shop — διάλεξε ποια θα περάσουν στην ουρά." },
  { id: "diff", label: "Διαφορά τιμής", hint: "Υπάρχουν στο e-shop με άλλη τιμή από αυτή που βγάζει ο κατάλογος." },
  { id: "exists", label: "Υπάρχουν", hint: "Όλοι οι κωδικοί που υπάρχουν ήδη στο e-shop." },
  { id: "uncertain", label: "Αβέβαια", hint: "Πιθανά διπλότυπα, πολλαπλά προϊόντα με τον ίδιο κωδικό ή μη ελεγμένα — χρειάζονται ματιά." },
  { id: "parked", label: "Παραμερισμένα", hint: "Όσα σημείωσες «Αγνόηση» ή «Αργότερα»." },
  { id: "all", label: "Όλα", hint: "Όλες οι γραμμές του καταλόγου." },
];

const hasDiff = (r: ResultRow, minPct: number) =>
  r.priceTarget != null && r.diff != null && Math.abs(r.diff) >= 0.01 && Math.abs(r.diffPct ?? 0) >= minPct;

export function ResultsTable({
  scanId,
  rows,
  supplier,
  shopBase,
  initialTab,
  prefixMode = false,
}: {
  initialTab?: string;
  /** supplier codes carry an invoice prefix in the shop ("501-TTG02") */
  prefixMode?: boolean;
  scanId: string;
  rows: ResultRow[];
  supplier: { searchTransform: TransformStep[]; searchUrlTemplate: string } | null;
  /** storefront base URL (for "view in e-shop" links), no token */
  shopBase: string | null;
}) {
  const [tab, setTab] = useState<Tab>(() =>
    TABS.some((t) => t.id === initialTab)
      ? (initialTab as Tab)
      : rows.some((r) => r.group === "new" && r.decision === "none")
        ? "new"
        : "all",
  );
  const [q, setQ] = useState("");
  const [minPct, setMinPct] = useState(0);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [active, setActive] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [confirm, setConfirm] = useState<ResultRow[] | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "warn" | "error"; text: string } | null>(null);
  const [pending, start] = useTransition();
  const [manualCode, setManualCode] = useState("");
  const [manualTitle, setManualTitle] = useState("");

  const inTab = (r: ResultRow, t: Tab) => {
    if (t === "all") return true;
    if (t === "parked") return r.decision !== "none";
    if (r.decision !== "none") return false;
    if (t === "diff") return hasDiff(r, minPct);
    return r.group === t;
  };

  const counts = useMemo(() => {
    const c = {} as Record<Tab, number>;
    for (const t of TABS) c[t.id] = rows.filter((r) => inTab(r, t.id)).length;
    return c;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, minPct]);

  const needle = q.trim().toLocaleLowerCase("el-GR");
  const visible = rows.filter(
    (r) =>
      inTab(r, tab) &&
      (!needle ||
        r.code.toLocaleLowerCase("el-GR").includes(needle) ||
        r.title.toLocaleLowerCase("el-GR").includes(needle) ||
        r.matches.some((m) => (m.name ?? "").toLocaleLowerCase("el-GR").includes(needle))),
  );
  const activeRow = visible.find((r) => r.id === active) ?? null;
  const visibleRef = useRef(visible);
  useEffect(() => {
    visibleRef.current = visible;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || (t && (t.closest("input, textarea, select, [contenteditable], [role=dialog]") != null))) return;
      const list = visibleRef.current;
      if (e.key === "Escape") return setActive(null);
      const dir = e.key === "ArrowDown" || e.key === "j" ? 1 : e.key === "ArrowUp" || e.key === "k" ? -1 : 0;
      if (!dir || !list.length) return;
      e.preventDefault();
      setActive((cur) => {
        const i = list.findIndex((r) => r.id === cur);
        const next = list[i < 0 ? 0 : Math.min(list.length - 1, Math.max(0, i + dir))];
        listRef.current?.querySelector(`[data-row="${next.id}"]`)?.scrollIntoView({ block: "nearest" });
        return next.id;
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const pickedRows = visible.filter((r) => picked.has(r.id));
  const queued = rows.filter((r) => r.selected).length;

  const act = (fn: () => Promise<{ ok: boolean; error?: string }>, okText?: string, after?: () => void) =>
    start(async () => {
      const r = await fn();
      setMsg(r.ok ? (okText ? { tone: "ok", text: okText } : null) : { tone: "error", text: r.error ?? "Σφάλμα" });
      if (r.ok) after?.();
    });

  const clearPick = () => setPicked(new Set());
  const togglePick = (id: number) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const allPicked = visible.length > 0 && visible.every((r) => picked.has(r.id));

  const searchUrl = (code: string) => {
    if (!supplier?.searchUrlTemplate) return null;
    const t = applyTransform(code, supplier.searchTransform);
    return t.error ? null : buildSearchUrl(supplier.searchUrlTemplate, t.output);
  };

  const priceable = (r: ResultRow) => r.priceTarget != null && r.final != null && r.diff != null && Math.abs(r.diff) >= 0.01 && !busyChange(r);
  const queueable = (r: ResultRow) => (r.group === "new" || r.ocStatus === "unchecked") && r.decision === "none" && !r.selected && r.sendStatus !== "sent";
  const pickedNew = pickedRows.filter(queueable);
  const pickedPrice = pickedRows.filter(priceable);

  return (
    <section className="card space-y-4 p-0">
      {/* tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] px-4 pt-4 pb-3">
        <div className="tabs flex-wrap">
          {TABS.map((t) => (
            <button
              key={t.id}
              className="tab"
              data-active={tab === t.id}
              onClick={() => {
                setTab(t.id);
                clearPick();
              }}
            >
              {t.label}
              <span className={`ml-1.5 rounded-full px-1.5 text-[11px] ${t.id === "diff" && counts.diff ? "bg-amber-500 text-white" : "bg-black/[0.06] dark:bg-white/10"}`}>
                {counts[t.id]}
              </span>
            </button>
          ))}
        </div>
        {queued > 0 && (
          <Link href="/work" className="btn-primary ml-auto">
            Ουρά εργασίας ({queued}) →
          </Link>
        )}
      </div>

      <div className="space-y-3 px-4">
        <p className="muted text-sm">{TABS.find((t) => t.id === tab)?.hint}</p>
        <div className="flex flex-wrap items-center gap-2">
          <input className="input max-w-xs" placeholder="Αναζήτηση κωδικού / τίτλου…" value={q} onChange={(e) => setQ(e.target.value)} />
          {(tab === "diff" || tab === "exists") && (
            <label className="flex items-center gap-2 text-sm">
              Διαφορά τουλάχιστον
              <select className="input w-24 py-1.5" value={minPct} onChange={(e) => setMinPct(Number(e.target.value))}>
                {[0, 1, 2, 5, 10, 20].map((n) => (
                  <option key={n} value={n}>
                    {n}%
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {/* bulk bar */}
        {pickedRows.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-primary-soft px-3 py-2 text-sm">
            <b>{pickedRows.length} επιλεγμένα</b>
            {pickedNew.length > 0 && (
              <button
                className="btn-primary"
                disabled={pending}
                onClick={() =>
                  act(
                    () => selectItemsAction(scanId, pickedNew.map((r) => r.id), true),
                    `${pickedNew.length} προϊόντα μπήκαν στην ουρά εργασίας.`,
                    clearPick,
                  )
                }
              >
                Στην ουρά ({pickedNew.length})
              </button>
            )}
            {pickedPrice.length > 0 && (
              <button className="btn-primary" disabled={pending} onClick={() => setConfirm(pickedPrice)}>
                Αλλαγή τιμής ({pickedPrice.length})…
              </button>
            )}
            {tab === "parked" ? (
              <button
                className="btn"
                disabled={pending}
                onClick={() => act(() => setDecisionAction(scanId, pickedRows.map((r) => r.id), "none"), undefined, clearPick)}
              >
                Επαναφορά
              </button>
            ) : (
              <>
                <button
                  className="btn"
                  disabled={pending}
                  onClick={() => act(() => setDecisionAction(scanId, pickedRows.map((r) => r.id), "ignore"), undefined, clearPick)}
                >
                  Αγνόηση
                </button>
                <button
                  className="btn"
                  disabled={pending}
                  onClick={() => act(() => setDecisionAction(scanId, pickedRows.map((r) => r.id), "later"), undefined, clearPick)}
                >
                  Αργότερα
                </button>
              </>
            )}
            <button className="btn-ghost ml-auto" onClick={clearPick}>
              Καθαρισμός
            </button>
          </div>
        )}
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      </div>

      {visible.length === 0 ? (
        <p className="muted px-4 pb-6 text-sm">Τίποτα σε αυτή την καρτέλα.</p>
      ) : (
        <div className="grid border-t border-line xl:grid-cols-[minmax(0,1fr)_400px]">
          <div ref={listRef} className="max-h-[44rem] min-w-0 overflow-auto">
            <table className="table">
              <thead>
                <tr>
                  <th className="w-8">
                    <input
                      type="checkbox"
                      checked={allPicked}
                      onChange={() => setPicked(allPicked ? new Set() : new Set(visible.map((r) => r.id)))}
                      aria-label="Επιλογή όλων"
                    />
                  </th>
                  <th>Κωδικός</th>
                  <th>Τίτλος</th>
                  <th className="text-right">Τελική</th>
                  <th className="text-right">e-shop</th>
                  <th className="text-right">Διαφ.</th>
                  <th>Κατάσταση</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <CompactRow key={r.id} r={r} active={r.id === activeRow?.id} picked={picked.has(r.id)} onPick={() => togglePick(r.id)} onOpen={() => setActive(r.id)} />
                ))}
              </tbody>
            </table>
          </div>
          {activeRow ? (
            <aside className="fixed inset-x-0 bottom-0 z-50 max-h-[80vh] overflow-y-auto rounded-t-2xl border-t border-line bg-surface shadow-2xl xl:static xl:z-auto xl:max-h-[44rem] xl:rounded-none xl:border-t-0 xl:border-l xl:shadow-none">
              <Inspector
                key={activeRow.id}
                r={activeRow}
                scanId={scanId}
                pending={pending}
                act={act}
                searchUrl={searchUrl(activeRow.code)}
                shopBase={shopBase}
                onPrice={() => setConfirm([activeRow])}
                priceable={priceable(activeRow)}
                prefixMode={prefixMode}
                onClose={() => setActive(null)}
                position={`${visible.indexOf(activeRow) + 1} από ${visible.length} · ↑↓ ή j/k`}
              />
            </aside>
          ) : (
            <aside className="hidden border-l border-line p-8 text-center text-sm muted xl:block">
              Διάλεξε μια γραμμή για λεπτομέρειες.
              <div className="mt-2 text-xs">
                <span className="kbd">↑</span> <span className="kbd">↓</span> ή <span className="kbd">j</span> <span className="kbd">k</span> για μετακίνηση
              </div>
            </aside>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-end gap-2 border-t border-[var(--border)] px-4 pt-3 pb-4">
        <label>
          <span className="label">Προσθήκη κωδικού που δεν εντοπίστηκε</span>
          <input className="input w-44 font-mono" value={manualCode} onChange={(e) => setManualCode(e.target.value)} placeholder="π.χ. 501-TTG02" />
        </label>
        <label className="min-w-64 flex-1">
          <span className="label">Τίτλος (προαιρετικός)</span>
          <input className="input" value={manualTitle} onChange={(e) => setManualTitle(e.target.value)} />
        </label>
        <button
          className="btn"
          disabled={pending || !manualCode.trim()}
          onClick={() =>
            start(async () => {
              const r = await addManualItemAction(scanId, manualCode, manualTitle);
              if (!r.ok) return setMsg({ tone: "error", text: r.error });
              setManualCode("");
              setManualTitle("");
              setMsg(r.data.checkError ? { tone: "warn", text: `Προστέθηκε, αλλά ο έλεγχος απέτυχε: ${r.data.checkError}` } : null);
            })
          }
        >
          Προσθήκη
        </button>
      </div>

      {confirm && (
        <PriceConfirm
          scanId={scanId}
          rows={confirm}
          onClose={(applied) => {
            setConfirm(null);
            if (applied) {
              clearPick();
              setMsg({
                tone: "ok",
                text: `${applied === 1 ? "Εφαρμόστηκε 1 αλλαγή" : `Εφαρμόστηκαν ${applied} αλλαγές`} τιμής — αναίρεση από το «Αλλαγές τιμών» πιο κάτω.`,
              });
            }
          }}
        />
      )}
    </section>
  );
}

const busyChange = (r: ResultRow) => r.lastChange?.status === "applying" || r.lastChange?.status === "undoing";

type Act = (fn: () => Promise<{ ok: boolean; error?: string }>, okText?: string, after?: () => void) => void;

function statusOf(r: ResultRow): { tone: "neutral" | "ok" | "warn" | "error" | "info"; label: string } {
  if (r.decision !== "none") return { tone: "neutral", label: r.decision === "ignore" ? "αγνοείται" : "αργότερα" };
  if (r.sendStatus === "sent") return { tone: "ok", label: "δημιουργήθηκε" };
  if (r.sendStatus === "sending") return { tone: "info", label: "στέλνεται" };
  if (r.lastChange?.status === "applied") return { tone: "ok", label: "τιμή άλλαξε" };
  if (r.group === "new") return r.selected ? { tone: "info", label: "στην ουρά" } : { tone: "ok", label: "νέο" };
  if (r.group === "exists") return r.diff != null && Math.abs(r.diff) >= 0.01 ? { tone: "warn", label: "άλλη τιμή" } : { tone: "neutral", label: "υπάρχει" };
  if (r.ocStatus === "unchecked") {
    if (r.selected) return { tone: "info", label: "στην ουρά · χωρίς έλεγχο" };
    return r.local.length ? { tone: "warn", label: "μάλλον υπάρχει" } : { tone: "neutral", label: "μη ελεγμένο" };
  }
  return { tone: "warn", label: r.ocStatus === "possible_duplicate" ? "πιθανό διπλότυπο" : `${r.matches.length} προϊόντα` };
}

function CompactRow({ r, active, picked, onPick, onOpen }: { r: ResultRow; active: boolean; picked: boolean; onPick: () => void; onOpen: () => void }) {
  const m = r.priceTarget ?? r.matches[0] ?? null;
  const diffTone = r.diff == null || Math.abs(r.diff) < 0.01 ? "" : r.diff > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400";
  const s = statusOf(r);
  return (
    <tr
      data-row={r.id}
      aria-selected={active}
      onClick={onOpen}
      className={`cursor-pointer ${active ? "!bg-selected shadow-[inset_3px_0_0_var(--primary)]" : picked ? "bg-primary-soft/50" : ""} ${r.decision !== "none" ? "opacity-60" : ""}`}
    >
      <td onClick={(e) => e.stopPropagation()}>
        <input type="checkbox" checked={picked} onChange={onPick} aria-label={`Επιλογή ${r.code}`} />
      </td>
      <td className="whitespace-nowrap">
        <div className="font-mono font-medium">{r.code}</div>
        {r.shopCode && r.shopCode !== r.code && (
          <div className={`font-mono text-[11px] ${r.group === "new" && !r.shopCodeSet ? "text-amber-600" : "muted"}`}>e-shop: {r.shopCode}</div>
        )}
      </td>
      <td className="max-w-0 w-full">
        <div className="truncate">{r.title || <span className="muted">—</span>}</div>
        {m?.name && r.group !== "new" && <div className="muted truncate text-[11px]">#{m.productId} {m.name}</div>}
      </td>
      <td className="text-right font-semibold whitespace-nowrap tabular-nums">
        {formatEur(r.final)}
        {r.override != null && <span className="ml-1 text-amber-600" title="χειροκίνητη τιμή">•</span>}
      </td>
      <td className="text-right whitespace-nowrap tabular-nums">
        {m?.gross != null ? (
          <>
            {formatEur(m.gross)}
            {m.specialGross != null && <div className="text-[11px] text-amber-600">προσφ. {formatEur(m.specialGross)}</div>}
          </>
        ) : (
          <span className="muted">—</span>
        )}
      </td>
      <td className={`text-right whitespace-nowrap tabular-nums ${diffTone}`}>
        {r.diff != null && Math.abs(r.diff) >= 0.01 ? formatPct(r.diffPct) : r.diff != null ? <span className="text-xs text-emerald-600">ίδια</span> : <span className="muted">—</span>}
      </td>
      <td className="whitespace-nowrap">
        <Badge tone={s.tone} dot>
          {s.label}
        </Badge>
      </td>
    </tr>
  );
}

function Inspector({
  r,
  scanId,
  pending,
  act,
  searchUrl,
  shopBase,
  onPrice,
  priceable,
  prefixMode,
  onClose,
  position,
}: {
  r: ResultRow;
  scanId: string;
  pending: boolean;
  act: Act;
  searchUrl: string | null;
  shopBase: string | null;
  onPrice: () => void;
  priceable: boolean;
  prefixMode: boolean;
  onClose: () => void;
  position: string;
}) {
  const [editing, setEditing] = useState(false);
  const m = r.priceTarget ?? r.matches[0] ?? null;
  const sent = r.sendStatus === "sent" || r.sendStatus === "sending";
  const diffTone = r.diff == null || Math.abs(r.diff) < 0.01 ? "" : r.diff > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400";
  const s = statusOf(r);

  const saveOverride = (raw: string) => {
    setEditing(false);
    const v = raw.trim() === "" ? null : Number(raw.replace(/\./g, "").replace(",", "."));
    if (v != null && !(v > 0)) return;
    if (v === r.override || (v != null && r.override == null && v === r.computed)) return;
    act(() => setPriceOverrideAction(scanId, r.id, v));
  };

  return (
    <div className="space-y-5 p-5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="display font-mono text-xl font-semibold">{r.code}</span>
            <Badge tone={s.tone} dot>
              {s.label}
            </Badge>
          </div>
          <div className="muted mt-1 flex flex-wrap gap-x-3 text-xs">
            <span>{position}</span>
            {r.pages.length > 0 && <span>σελ. {r.pages.join(", ")}</span>}
            {r.source === "manual" && <span>χειροκίνητη γραμμή</span>}
            {searchUrl && (
              <a className="text-primary-text hover:underline" href={searchUrl} target="_blank" rel="noreferrer noopener">
                στον προμηθευτή ↗
              </a>
            )}
          </div>
        </div>
        <button className="btn size-9 px-0" onClick={onClose} aria-label="Κλείσιμο" title="Κλείσιμο (Esc)">
          ✕
        </button>
      </div>

      <label className="block">
        <span className="label">Τίτλος</span>
        <input
          key={`${r.id}:${r.title}`}
          className="input"
          defaultValue={r.title}
          onBlur={(e) => {
            const v = e.target.value;
            if (v.trim() !== r.title) act(() => updateTitleAction(r.id, v));
          }}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
        {r.context && <span className="muted mt-1 block font-mono text-[11px] break-words">PDF: {r.context}</span>}
      </label>

      {(r.group === "new" || r.ocStatus === "unchecked") && prefixMode && (
        <div>
          <span className="label">Κωδικός στο e-shop</span>
          <ShopCodeInput r={r} scanId={scanId} act={act} locked={sent} />
        </div>
      )}

      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line">
        <div className="bg-surface p-3">
          <div className="muted text-[11px]">Τιμή PDF</div>
          <div className="mt-0.5 font-mono tabular-nums">{r.priceRaw ?? "—"}</div>
        </div>
        <div className="bg-surface p-3">
          <div className="muted text-[11px]">Τελική (με ΦΠΑ)</div>
          {editing ? (
            <input
              autoFocus
              className="input mt-0.5 py-1 text-right"
              defaultValue={r.final != null ? r.final.toFixed(2).replace(".", ",") : ""}
              onBlur={(e) => saveOverride(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                if (e.key === "Escape") setEditing(false);
              }}
            />
          ) : (
            <button className="mt-0.5 rounded font-semibold tabular-nums hover:underline" title="Κλικ για χειροκίνητη τιμή" onClick={() => setEditing(true)} disabled={pending}>
              {formatEur(r.final)} ✎
            </button>
          )}
          {r.override != null && (
            <div className="text-[11px]">
              <span className="text-amber-600">χειροκίνητη</span>{" "}
              <button className="text-primary-text hover:underline" onClick={() => act(() => setPriceOverrideAction(scanId, r.id, null))}>
                ↺ {formatEur(r.computed)}
              </button>
            </div>
          )}
        </div>
        <div className="bg-surface p-3">
          <div className="muted text-[11px]">e-shop</div>
          {m?.gross != null ? (
            <>
              <div className={`mt-0.5 tabular-nums ${m.specialGross != null ? "muted line-through" : ""}`}>{formatEur(m.gross)}</div>
              {m.specialGross != null && (
                <div className="text-[11px] text-amber-600">
                  προσφορά {formatEur(m.specialGross)}
                  {m.specialEnd && ` έως ${m.specialEnd.split("-").reverse().join("/")}`}
                </div>
              )}
            </>
          ) : (
            <div className="muted mt-0.5" title={r.matches.length ? "Η γέφυρα δεν επιστρέφει τιμές" : undefined}>
              {r.matches.length ? "?" : "—"}
            </div>
          )}
        </div>
        <div className="bg-surface p-3">
          <div className="muted text-[11px]">Διαφορά</div>
          <div className={`mt-0.5 font-semibold tabular-nums ${diffTone}`}>
            {r.diff != null && Math.abs(r.diff) >= 0.01 ? (
              <>
                {formatPct(r.diffPct)}{" "}
                <span className="text-xs font-normal">
                  ({r.diff > 0 ? "+" : ""}
                  {formatEur(r.diff)})
                </span>
              </>
            ) : r.diff != null ? (
              "ίδια"
            ) : (
              "—"
            )}
          </div>
        </div>
      </div>

      {r.matches.length > 0 && (
        <div>
          <div className="label">Στο e-shop</div>
          <ul className="space-y-1.5">
            {r.matches.map((x) => (
              <li key={x.productId} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm">
                <span className="font-mono text-xs muted">#{x.productId}</span>
                <span className="min-w-0 flex-1 truncate" title={x.name ?? ""}>
                  <span className="font-mono">{x.model}</span> · {x.name ?? "—"}
                </span>
                {x.status === 0 && <Badge>ανενεργό</Badge>}
                {shopBase && (
                  <a className="text-primary-text hover:underline" href={`${shopBase}index.php?route=product/product&product_id=${x.productId}`} target="_blank" rel="noreferrer noopener">
                    ↗
                  </a>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {r.otherScans.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {r.otherScans.map((o) => (
            <Badge key={o.scanId} tone="info">
              και στον {o.fileName}
              {o.selected ? " · στην ουρά εκεί" : ""}
            </Badge>
          ))}
        </div>
      )}

      {r.lastChange && <ChangeLine c={r.lastChange} pending={pending} act={act} />}

      {r.ocStatus === "unchecked" && (
        <div className={`rounded-xl px-3 py-2 text-xs ring-1 ring-inset ${r.local.length ? "bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300" : "bg-surface-2 ring-[var(--border)]"}`}>
          <div className="font-semibold">Δεν έχει ελεγχθεί στο e-shop</div>
          {r.local.length ? (
            <div className="mt-0.5">
              Η τοπική λίστα κωδικών λέει ότι <b>μάλλον υπάρχει</b>:{" "}
              {r.local.slice(0, 3).map((m) => `#${m.productId} ${m.model}${m.status === 0 ? " (ανενεργό)" : ""}`).join(", ")}.
            </div>
          ) : (
            <div className="mt-0.5 muted">Δεν βρέθηκε στην τοπική λίστα κωδικών. Ο οριστικός έλεγχος γίνεται αυτόματα πριν την αποστολή.</div>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-t border-line pt-4">
        {r.decision !== "none" ? (
          <button className="btn" disabled={pending} onClick={() => act(() => setDecisionAction(scanId, [r.id], "none"))}>
            Επαναφορά
          </button>
        ) : r.group === "new" ? (
          sent ? (
            <Link href={`/work/${r.id}`} className="btn btn-primary">
              Άνοιγμα προϊόντος →
            </Link>
          ) : r.selected ? (
            <>
              <Link href={`/work/${r.id}`} className="btn btn-primary">
                Επεξεργασία →
              </Link>
              <button className="btn text-red-600" disabled={pending} onClick={() => act(() => selectItemsAction(scanId, [r.id], false))}>
                Αφαίρεση από ουρά
              </button>
            </>
          ) : (
            <button className="btn btn-primary" disabled={pending} onClick={() => act(() => selectItemsAction(scanId, [r.id], true), `${r.code}: στην ουρά.`)}>
              + Στην ουρά
            </button>
          )
        ) : r.ocStatus === "unchecked" ? (
          r.selected ? (
            <>
              <Link href={`/work/${r.id}`} className="btn btn-primary">
                Επεξεργασία →
              </Link>
              <button className="btn text-red-600" disabled={pending} onClick={() => act(() => selectItemsAction(scanId, [r.id], false))}>
                Αφαίρεση από ουρά
              </button>
            </>
          ) : (
            <button className="btn btn-primary" disabled={pending} onClick={() => act(() => selectItemsAction(scanId, [r.id], true), `${r.code}: στην ουρά (χωρίς έλεγχο).`)}>
              + Στην ουρά (χωρίς έλεγχο)
            </button>
          )
        ) : priceable ? (
          <button className="btn btn-primary" disabled={pending} onClick={onPrice}>
            Αλλαγή τιμής…
          </button>
        ) : null}
        {r.decision === "none" && !r.selected && !sent && (
          <>
            <button className="btn" disabled={pending} onClick={() => act(() => setDecisionAction(scanId, [r.id], "ignore"))}>
              Αγνόηση
            </button>
            <button className="btn" disabled={pending} onClick={() => act(() => setDecisionAction(scanId, [r.id], "later"))}>
              Αργότερα
            </button>
            {r.source === "manual" && (
              <button className="btn text-red-600" disabled={pending} onClick={() => act(() => deleteItemAction(scanId, r.id))}>
                Διαγραφή
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function ChangeLine({
  c,
  pending,
  act,
}: {
  c: NonNullable<ResultRow["lastChange"]>;
  pending: boolean;
  act: (fn: () => Promise<{ ok: boolean; error?: string }>, okText?: string) => void;
}) {
  if (c.status === "applied")
    return (
      <div className="text-[11px]">
        <span className="text-emerald-600">
          ✓ άλλαξε {formatEur(c.oldGross)} → {formatEur(c.newGross)}
        </span>{" "}
        <button
          className="text-primary hover:underline"
          disabled={pending}
          onClick={() => {
            if (window.confirm(`Επαναφορά της τιμής σε ${formatEur(c.oldGross)};`)) act(() => undoPriceChangeAction(c.id), "Η τιμή επανήλθε.");
          }}
        >
          αναίρεση
        </button>
        {c.error && <div className="text-red-600">{c.error}</div>}
      </div>
    );
  if (c.status === "undone") return <div className="muted text-[11px]">↺ αναιρέθηκε ({formatEur(c.oldGross)})</div>;
  if (c.status === "error") return <div className="text-[11px] text-red-600">✕ {c.error}</div>;
  return <div className="muted text-[11px]">σε εξέλιξη…</div>;
}

function ShopCodeInput({
  r,
  scanId,
  act,
  locked,
}: {
  r: ResultRow;
  scanId: string;
  act: (fn: () => Promise<{ ok: boolean; error?: string }>, okText?: string) => void;
  locked: boolean;
}) {
  return (
    <div className="mt-1" title="Πλήρης κωδικός στο e-shop, όπως στο τιμολόγιο (πρόθεμα-κωδικός)">
      <input
        key={`${r.id}:${r.shopCode}`}
        className={`input w-36 py-0.5 font-mono text-[11px] ${r.shopCodeSet ? "" : "border-dashed text-amber-700 dark:text-amber-300"}`}
        defaultValue={r.shopCode ?? ""}
        placeholder={`ΠΡΟΘΕΜΑ-${r.code}`}
        disabled={locked}
        onBlur={(e) => {
          const v = e.target.value.trim();
          if (v === (r.shopCode ?? "") && (r.shopCodeSet || !v)) return;
          act(() => setOcCodeAction(scanId, r.id, v || null));
        }}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      />
      {!r.shopCodeSet && <div className="text-[10px] text-amber-600">{r.shopCode ? "πρόταση — έλεγξε με το τιμολόγιο" : "γράψε τον κωδικό e-shop"}</div>}
    </div>
  );
}
