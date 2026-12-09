"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { searchAction, type SearchHit } from "@/app/actions/search";
import { IconFile, IconInbox, IconPlug, IconQueue, IconSearch, IconStar, IconTruck } from "@/components/icons";

type Row = { key: string; href: string; title: string; meta?: string; icon: typeof IconFile; group: string };

const NAV: Row[] = [
  { key: "n/", href: "/", title: "Σήμερα", icon: IconInbox, group: "Μετάβαση" },
  { key: "n/scans", href: "/scans", title: "Κατάλογοι PDF", icon: IconFile, group: "Μετάβαση" },
  { key: "n/scans/new", href: "/scans/new", title: "Νέος κατάλογος (ανέβασμα PDF)", icon: IconFile, group: "Μετάβαση" },
  { key: "n/work", href: "/work", title: "Ουρά εργασίας", icon: IconQueue, group: "Μετάβαση" },
  { key: "n/suppliers", href: "/suppliers", title: "Προμηθευτές", icon: IconTruck, group: "Μετάβαση" },
  { key: "n/manufacturers", href: "/manufacturers", title: "Κατασκευαστές & λογότυπα", icon: IconStar, group: "Μετάβαση" },
  { key: "n/settings", href: "/settings", title: "Σύνδεση OpenCart", icon: IconPlug, group: "Μετάβαση" },
];

function hitRow(h: SearchHit): Row {
  return h.kind === "item"
    ? { key: `i${h.id}`, href: `/work/${h.id}`, title: h.title || h.code, meta: `${h.code} · ${h.supplier} · ${h.status}`, icon: IconQueue, group: "Προϊόντα καταλόγων" }
    : { key: `s${h.id}`, href: `/scans/${h.id}`, title: h.title, meta: h.supplier, icon: IconFile, group: "Κατάλογοι" };
}

/** ⌘K button for the top bar plus the dialog it opens. Searches the local database only. */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-10 w-full max-w-md items-center gap-2 rounded-xl border border-line bg-surface px-3 text-left text-sm muted transition hover:border-line-strong"
      >
        <IconSearch width={16} height={16} />
        <span className="flex-1 truncate">Αναζήτηση κωδικού, προϊόντος, καταλόγου…</span>
        <span className="kbd hidden sm:inline-flex">⌘K</span>
      </button>
      {open && <Dialog onClose={() => setOpen(false)} />}
    </>
  );
}

function Dialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [sel, setSel] = useState(0);
  const [pending, start] = useTransition();
  const seq = useRef(0);

  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    const term = q.trim();
    const my = ++seq.current;
    if (term.length < 2) return;
    const t = setTimeout(() => {
      start(async () => {
        const r = await searchAction(term).catch(() => []);
        if (my === seq.current) setHits(r);
      });
    }, 160);
    return () => clearTimeout(t);
  }, [q]);

  const term = q.trim().toLowerCase();
  const nav = NAV.filter((n) => !term || n.title.toLowerCase().includes(term));
  const rows = [...(term.length >= 2 ? hits.map(hitRow) : []), ...nav];
  const cur = Math.min(sel, Math.max(rows.length - 1, 0));

  const go = (r: Row | undefined) => {
    if (!r) return;
    onClose();
    router.push(r.href);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") onClose();
    else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSel((cur + 1) % Math.max(rows.length, 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSel((cur - 1 + rows.length) % Math.max(rows.length, 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(rows[cur]);
    }
  };

  let lastGroup = "";
  return (
    <div className="fixed inset-0 z-[100] flex items-start justify-center bg-black/40 px-4 pt-[12vh] backdrop-blur-[2px]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Αναζήτηση και εντολές"
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <div className="flex items-center gap-3 border-b border-line px-4">
          <IconSearch width={18} height={18} className="muted" />
          <input
            ref={input}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setSel(0);
            }}
            placeholder="Κωδικός, τίτλος, κατάλογος ή σελίδα…"
            className="h-14 flex-1 bg-transparent text-[15px] outline-none"
            role="combobox"
            aria-expanded="true"
            aria-controls="cmdk-list"
            aria-activedescendant={rows[cur] ? `cmdk-${rows[cur].key}` : undefined}
          />
          {pending && <span className="text-xs muted">ψάχνω…</span>}
          <span className="kbd">Esc</span>
        </div>
        <ul id="cmdk-list" role="listbox" className="max-h-[55vh] overflow-y-auto p-2">
          {rows.length === 0 && <li className="px-3 py-6 text-center text-sm muted">{pending ? "Αναζήτηση…" : "Δεν βρέθηκε τίποτα."}</li>}
          {rows.map((r, i) => {
            const head = r.group !== lastGroup ? (lastGroup = r.group) : null;
            return (
              <li key={r.key} role="presentation">
                {head && <div className="px-3 pt-2 pb-1 text-[11px] font-semibold tracking-wide uppercase muted">{head}</div>}
                <div
                  id={`cmdk-${r.key}`}
                  role="option"
                  aria-selected={i === cur}
                  onMouseMove={() => setSel(i)}
                  onClick={() => go(r)}
                  className={`flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 ${i === cur ? "bg-primary-soft text-primary-text" : ""}`}
                >
                  <r.icon width={17} height={17} className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{r.title}</span>
                  {r.meta && <span className="shrink-0 font-mono text-xs muted">{r.meta}</span>}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="flex gap-4 border-t border-line px-4 py-2 text-xs muted">
          <span><span className="kbd">↑↓</span> επιλογή</span>
          <span><span className="kbd">↵</span> άνοιγμα</span>
          <span className="ml-auto">μόνο τοπικά δεδομένα</span>
        </div>
      </div>
    </div>
  );
}
