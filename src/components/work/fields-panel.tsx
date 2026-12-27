"use client";

import { useMemo, useState, useSyncExternalStore, useTransition } from "react";
import { addManufacturerAliasAction, createManufacturerAction, generateAiAction, resetFieldsAction, saveFieldsAction } from "@/app/actions/work";
import { Badge, Notice } from "@/components/ui";
import { CREDIT_EVENT } from "@/components/shell/credit-meter";
import { LogoPicker } from "@/components/manufacturers/logo-picker";
import type { LogoCandidate } from "@/lib/manufacturers/logo";
import { nameKey, type ManufacturerHint } from "@/lib/suppliers/manufacturer";
import type { AiResult, ProductFieldsDraft } from "@/lib/work/types";

type Option = { id: number; label: string };
type Reference = { categories: Option[]; manufacturers: Option[]; taxClasses: (Option & { vat: number })[]; stockStatuses: Option[] };

const round2 = (n: number) => Math.round(n * 100) / 100;

export function FieldsPanel({
  itemId,
  locked,
  initial,
  ai,
  aiModel,
  aiAt = null,
  aiConfigured,
  modelName,
  reference,
  titleSuffix,
  catalogueTitle,
  cataloguePrice = null,
  supplierPrice = null,
  manufacturerHint = null,
}: {
  cataloguePrice?: string | null;
  /** price from the supplier's product page after the pricing rule (gross = final with VAT) */
  supplierPrice?: { label: string | null; gross: number | null; rule: string; note: string | null; vatPct: number } | null;
  manufacturerHint?: ManufacturerHint | null;
  itemId: number;
  locked: boolean;
  initial: ProductFieldsDraft;
  ai: AiResult | null;
  aiModel: string | null;
  aiAt?: string | null;
  aiConfigured: boolean;
  modelName: string;
  reference: Reference;
  titleSuffix: string;
  catalogueTitle: string;
}) {
  const [f, setF] = useState<ProductFieldsDraft>(initial);
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "error" | "info" | "warn"; text: string } | null>(null);
  const [pending, start] = useTransition();
  const [aiBusy, setAiBusy] = useState(false);
  const [catFilter, setCatFilter] = useState("");
  const [showHtml, setShowHtml] = useState(false);

  const set = <K extends keyof ProductFieldsDraft>(k: K, v: ProductFieldsDraft[K]) => {
    setF((p) => ({ ...p, [k]: v }));
    setDirty(true);
  };

  const vat = reference.taxClasses.find((t) => t.id === f.tax_class_id)?.vat ?? 0;
  const catLabel = (id: number) => reference.categories.find((c) => c.id === id)?.label ?? `#${id} (άγνωστη)`;
  const filteredCats = useMemo(() => {
    const q = catFilter.trim().toLowerCase();
    if (q.length < 2) return [];
    return reference.categories.filter((c) => c.label.toLowerCase().includes(q) || String(c.id) === q).slice(0, 40);
  }, [catFilter, reference.categories]);

  const save = () =>
    start(async () => {
      setMsg(null);
      const r = await saveFieldsAction(itemId, f);
      if (r.ok) {
        setDirty(false);
        setMsg({ tone: "ok", text: "Αποθηκεύτηκε." });
      } else setMsg({ tone: "error", text: r.error });
    });

  const runAi = async () => {
    if (dirty && !confirm("Υπάρχουν μη αποθηκευμένες αλλαγές και θα χαθούν. Το AI συμπληρώνει μόνο τα πεδία που δεν έχεις αλλάξει· για τα υπόλοιπα δίνει προτάσεις. Συνέχεια;")) return;
    setAiBusy(true);
    setMsg({ tone: "info", text: `Το ${modelName} γράφει… (10–60″)` });
    const r = await generateAiAction(itemId);
    setAiBusy(false);
    window.dispatchEvent(new Event(CREDIT_EVENT));
    if (!r.ok) setMsg({ tone: "error", text: r.error });
    // success: the page refreshes and this panel remounts with the new fields (key = ai time)
  };

  const reset = () =>
    start(async () => {
      if (!confirm("Επαναφορά των πεδίων στις αρχικές τιμές (κατάλογος + AI);")) return;
      const r = await resetFieldsAction(itemId);
      if (!r.ok) setMsg({ tone: "error", text: r.error });
      else window.location.reload();
    });

  const counter = (s: string | undefined, max: number, ideal?: [number, number]) => {
    const n = (s ?? "").length;
    const tone = n > max ? "text-red-600" : ideal && (n < ideal[0] || n > ideal[1]) ? "text-amber-600" : "muted";
    return <span className={`text-xs ${tone}`}>{n}/{ideal ? `${ideal[0]}–${ideal[1]}` : max}</span>;
  };

  const dis = locked || pending || aiBusy;

  return (
    <section className="card space-y-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1">
          <h2 className="card-title">Κείμενα, SEO & κατηγορία</h2>
          <p className="muted text-sm">
            Το AI γράφει ελληνική περιγραφή, meta και προτείνει κατηγορία <b>μόνο</b> από τις υπάρχουσες του καταστήματος. Όλα
            επεξεργάσιμα.
          </p>
        </div>
        <button className="btn-primary" disabled={dis || !aiConfigured} onClick={runAi}>
          {aiBusy ? "Δημιουργία…" : ai ? "Ξανά με AI" : "Δημιουργία με AI"}
        </button>
      </div>
      {!aiConfigured && (
        <Notice tone="warn">
          Το AI δεν είναι ρυθμισμένο: πρόσθεσε <span className="font-mono">ANTHROPIC_API_KEY=…</span> στο <span className="font-mono">.env.local</span> και
          κάνε restart το <span className="font-mono">npm run dev</span>. Μπορείς να συμπληρώσεις τα πεδία και χειροκίνητα.
        </Notice>
      )}
      {ai && (
        <AiSuggestions
          key={aiAt ?? "ai"}
          storageKey={`cartflow-ai-rejected:${itemId}:${aiAt ?? ""}`}
          ai={ai}
          aiModel={aiModel}
          current={f}
          catLabel={catLabel}
          disabled={dis}
          onAccept={(patch) => {
            setF((p) => ({ ...p, ...patch }));
            setDirty(true);
          }}
        />
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <div className="md:col-span-2">
          <div className="flex items-baseline justify-between">
            <label className="label">Τίτλος προϊόντος</label>
            {counter(f.name, 255)}
          </div>
          <input className="input" value={f.name ?? ""} disabled={dis} onChange={(e) => set("name", e.target.value)} />
          <p className="muted mt-1 text-xs">
            Κατάλογος: «{catalogueTitle || "—"}»
            {titleSuffix && !(f.name ?? "").toUpperCase().endsWith(titleSuffix.toUpperCase()) && (
              <span className="ml-2 text-amber-600">⚠ δεν τελειώνει σε «{titleSuffix}»</span>
            )}
          </p>
        </div>
        <div>
          <div className="flex items-baseline justify-between">
            <label className="label">Meta title</label>
            {counter(f.meta_title, 255, [30, 60])}
          </div>
          <input className="input" value={f.meta_title ?? ""} disabled={dis} onChange={(e) => set("meta_title", e.target.value)} />
        </div>
        <div>
          <div className="flex items-baseline justify-between">
            <label className="label">SEO URL (keyword)</label>
            {counter(f.seo_keyword, 200)}
          </div>
          <input
            className="input font-mono"
            value={f.seo_keyword ?? ""}
            disabled={dis}
            onChange={(e) => set("seo_keyword", e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))}
          />
        </div>
        <div className="md:col-span-2">
          <div className="flex items-baseline justify-between">
            <label className="label">Meta description</label>
            {counter(f.meta_description, 255, [120, 155])}
          </div>
          <textarea className="input min-h-16" value={f.meta_description ?? ""} disabled={dis} onChange={(e) => set("meta_description", e.target.value)} />
        </div>
        <div>
          <label className="label">Meta keywords</label>
          <input className="input" value={f.meta_keyword ?? ""} disabled={dis} onChange={(e) => set("meta_keyword", e.target.value)} />
        </div>
        <div>
          <label className="label">Tags</label>
          <input className="input" value={f.tag ?? ""} disabled={dis} onChange={(e) => set("tag", e.target.value)} />
        </div>
        <div className="md:col-span-2">
          <div className="flex items-baseline justify-between">
            <label className="label">Περιγραφή</label>
            <button className="text-xs text-blue-600 underline" onClick={() => setShowHtml((s) => !s)}>
              {showHtml ? "Προεπισκόπηση" : "Επεξεργασία HTML"}
            </button>
          </div>
          {showHtml ? (
            <textarea className="input min-h-48 font-mono text-xs" value={f.description ?? ""} disabled={dis} onChange={(e) => set("description", e.target.value)} />
          ) : (
            <div
              className="prose-sm min-h-24 rounded-lg border border-black/10 p-3 text-sm dark:border-white/10 [&_li]:ml-5 [&_li]:list-disc [&_p]:mb-2"
              // Rendered from our own field; it is whitelist-sanitized on the server before it can be sent.
              dangerouslySetInnerHTML={{ __html: escapeForPreview(f.description ?? "") }}
            />
          )}
        </div>

        <div className="md:col-span-2">
          <label className="label">Κατηγορίες (υπάρχουσες στο OpenCart)</label>
          <div className="mb-2 flex flex-wrap gap-1">
            {(f.category_ids ?? []).length === 0 && <span className="muted text-sm">Καμία</span>}
            {(f.category_ids ?? []).map((id, i) => (
              <span key={id} className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 text-xs text-blue-900 dark:bg-blue-500/15 dark:text-blue-200">
                {i === 0 && <b>κύρια ·</b>} {catLabel(id)}
                {!dis && (
                  <button onClick={() => set("category_ids", (f.category_ids ?? []).filter((x) => x !== id))} title="Αφαίρεση">
                    ×
                  </button>
                )}
              </span>
            ))}
          </div>
          <input
            className="input"
            placeholder="Αναζήτηση κατηγορίας (τουλάχιστον 2 γράμματα)…"
            value={catFilter}
            disabled={dis}
            onChange={(e) => setCatFilter(e.target.value)}
          />
          {filteredCats.length > 0 && (
            <div className="mt-1 max-h-56 overflow-y-auto rounded-lg border border-black/10 dark:border-white/10">
              {filteredCats.map((c) => {
                const on = (f.category_ids ?? []).includes(c.id);
                return (
                  <button
                    key={c.id}
                    className={`block w-full px-3 py-1 text-left text-sm hover:bg-black/5 dark:hover:bg-white/10 ${on ? "font-semibold" : ""}`}
                    onClick={() =>
                      set("category_ids", on ? (f.category_ids ?? []).filter((x) => x !== c.id) : [...(f.category_ids ?? []), c.id].slice(0, 10))
                    }
                  >
                    {on ? "✓ " : ""}
                    {c.label} <span className="muted text-xs">#{c.id}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div>
          <Select label="Κατασκευαστής" value={f.manufacturer_id ?? null} options={reference.manufacturers} disabled={dis} onChange={(v) => set("manufacturer_id", v)} />
          <ManufacturerHintRow
            itemId={itemId}
            hint={manufacturerHint}
            current={f.manufacturer_id ?? null}
            disabled={dis}
            aiAvailable={aiConfigured}
            context={catalogueTitle}
            manufacturers={reference.manufacturers}
            onUse={(id) => set("manufacturer_id", id)}
          />
        </div>
        <Select label="Φορολογική κλάση (ΦΠΑ)" value={f.tax_class_id ?? null} options={reference.taxClasses} disabled={dis} onChange={(v) => set("tax_class_id", v)} />
        <Select label="Κατάσταση αποθέματος (όταν 0 τεμ.)" value={f.stock_status_id ?? null} options={reference.stockStatuses} disabled={dis} onChange={(v) => set("stock_status_id", v)} />
        <div>
          <label className="label">Ποσότητα</label>
          <input
            className="input"
            type="number"
            min={0}
            value={f.quantity ?? 0}
            disabled={dis}
            onChange={(e) => set("quantity", Math.max(0, Math.floor(Number(e.target.value) || 0)))}
          />
        </div>
        {vat ? (
          <div>
            <label className="label">Τιμή χωρίς ΦΠΑ (αποθηκεύεται στο OpenCart)</label>
            <input
              className="input"
              type="number"
              min={0}
              step="0.01"
              value={f.price ?? ""}
              disabled={dis}
              onChange={(e) => set("price", e.target.value === "" ? undefined : Number(e.target.value))}
            />
          </div>
        ) : null}
        <div>
          <label className="label">{vat ? `Τιμή με ΦΠΑ (${vat}%)` : "Τελική τιμή με ΦΠΑ (έτσι αποθηκεύεται, χωρίς φορολογική κλάση)"}</label>
          <input
            className="input"
            type="number"
            min={0}
            step="0.01"
            value={f.price == null ? "" : round2(f.price * (1 + vat / 100))}
            disabled={dis}
            onChange={(e) => set("price", e.target.value === "" ? undefined : Math.round((Number(e.target.value) / (1 + vat / 100)) * 10000) / 10000)}
          />
        </div>
      </div>

      {supplierPrice && (
        <div className="rounded-xl border border-line px-3 py-2.5 text-sm">
          {supplierPrice.label && supplierPrice.gross != null && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                <span className="muted">Τιμή στη σελίδα του προμηθευτή:</span> <b>{supplierPrice.label}</b> →{" "}
                <b>{supplierPrice.gross.toFixed(2).replace(".", ",")} €</b> <span className="muted text-xs">με ΦΠΑ ({supplierPrice.rule})</span>
              </span>
              {!dis &&
                (() => {
                  const net = Math.round((supplierPrice.gross / (1 + vat / 100)) * 10000) / 10000;
                  return f.price != null && Math.abs(f.price - net) < 0.005 ? (
                    <Badge tone="ok">σε χρήση</Badge>
                  ) : (
                    <button className="btn h-8 px-3 text-xs" onClick={() => set("price", net)}>
                      Χρήση αυτής της τιμής
                    </button>
                  );
                })()}
            </div>
          )}
          {cataloguePrice && supplierPrice.label && <div className="mt-1 text-xs muted">Ο κατάλογος έχει δική του τιμή ({cataloguePrice}), αυτή χρησιμοποιείται πρώτη.</div>}
          {supplierPrice.note && <div className="mt-1 text-xs text-amber-700 dark:text-amber-300">{supplierPrice.note}</div>}
        </div>
      )}

      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn-primary" disabled={dis || !dirty} onClick={save}>
          {pending ? "Αποθήκευση…" : "Αποθήκευση πεδίων"}
        </button>
        {dirty && <Badge tone="warn">μη αποθηκευμένες αλλαγές</Badge>}
        <button className="btn ml-auto" disabled={dis} onClick={reset}>
          Επαναφορά
        </button>
      </div>
    </section>
  );
}

function Select({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: number | null;
  options: Option[];
  disabled: boolean;
  onChange: (v: number | null) => void;
}) {
  const missing = value != null && !options.some((o) => o.id === value);
  return (
    <div>
      <label className="label">{label}</label>
      <select className="input" value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}>
        <option value="">— κανένα —</option>
        {missing && <option value={value!}>#{value} (δεν υπάρχει στο cache)</option>}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Client-side preview: allow only the same simple tags the server keeps; everything else is escaped. */
function escapeForPreview(html: string): string {
  const esc = html.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return esc.replace(/&lt;(\/?)(p|br|ul|ol|li|strong|b|em|i|h3|h4|table|thead|tbody|tr|th|td)\s*\/?&gt;/gi, "<$1$2>");
}

/** Manufacturer found in the catalogue title: use it, or create it in the shop (confirmed, INSERT-only). */
function ManufacturerHintRow({
  itemId,
  hint,
  current,
  disabled,
  onUse,
  aiAvailable,
  context,
  manufacturers,
}: {
  aiAvailable: boolean;
  context: string;
  manufacturers: Option[];
  itemId: number;
  hint: ManufacturerHint | null;
  current: number | null;
  disabled: boolean;
  onUse: (id: number) => void;
}) {
  const [name, setName] = useState(hint?.kind === "new" ? hint.name : "");
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ tone: "ok" | "error" | "warn"; text: string } | null>(null);
  const [logo, setLogo] = useState<LogoCandidate | null>(null);
  const [showLogo, setShowLogo] = useState(false);
  const [aliasId, setAliasId] = useState<number | null>(null);
  if (!hint) return null;

  if (hint.kind === "existing") {
    return (
      <p className="mt-1 text-xs">
        {current === hint.id ? (
          <span className="muted">
            ✓ Από τον τίτλο («{hint.word}»{nameKey(hint.word) !== nameKey(hint.name) ? ` = ${hint.name}` : ""})
          </span>
        ) : (
          <>
            <span className="muted">Στον τίτλο βρέθηκε: </span>
            <b>{hint.name}</b>{" "}
            <button className="underline" disabled={disabled} onClick={() => onUse(hint.id)}>
              Χρήση
            </button>
          </>
        )}
      </p>
    );
  }

  const create = () =>
    start(async () => {
      setMsg(null);
      const n = name.trim();
      if (!confirm(`Δημιουργία ΝΕΟΥ κατασκευαστή «${n}» στο e-shop${logo ? " με το λογότυπο που διάλεξες" : " χωρίς λογότυπο"}; (Δεν αλλάζει κανέναν υπάρχοντα.)`)) return;
      const r = await createManufacturerAction(itemId, n, logo?.id);
      if (!r.ok) return setMsg({ tone: "error", text: r.error });
      onUse(r.data.id);
      if (r.data.logoError)
        return setMsg({
          tone: "warn",
          text: `Δημιουργήθηκε ο «${r.data.name}» (#${r.data.id}) και μπήκε στο προϊόν (πάτα Αποθήκευση), αλλά το λογότυπο δεν μπήκε: ${r.data.logoError}. Βάλ' το από τη σελίδα Κατασκευαστές.`,
        });
      setMsg({
        tone: "ok",
        text: r.data.created
          ? `Δημιουργήθηκε ο «${r.data.name}» (#${r.data.id}) και μπήκε στο προϊόν — πάτα Αποθήκευση.`
          : `Υπήρχε ήδη ως «${r.data.name}» (#${r.data.id}) — μπήκε στο προϊόν, πάτα Αποθήκευση.`,
      });
    });

  const alias = () =>
    start(async () => {
      if (aliasId == null) return;
      setMsg(null);
      const r = await addManufacturerAliasAction(itemId, hint.word, aliasId);
      if (!r.ok) return setMsg({ tone: "error", text: r.error });
      onUse(r.data.id);
      setMsg({
        tone: "ok",
        text: `Από εδώ και πέρα «${hint.word}» = ${r.data.name} για όλα τα προϊόντα αυτού του προμηθευτή. Μπήκε στο προϊόν — πάτα Αποθήκευση.`,
      });
    });

  return (
    <div className="mt-1 rounded-lg bg-amber-500/10 p-2 text-xs ring-1 ring-amber-500/30 ring-inset">
      <div className="mb-1">
        Νέος κατασκευαστής από τον τίτλο: δεν υπάρχει στο e-shop κατασκευαστής «{hint.word}».
      </div>
      <div className="flex items-center gap-2">
        <input className="input h-8 w-40 text-xs" value={name} maxLength={64} disabled={disabled || pending} onChange={(e) => setName(e.target.value)} />
        <button className="btn h-8 text-xs" disabled={disabled || pending || name.trim().length < 2} onClick={create}>
          {pending ? "…" : logo ? "Δημιουργία με λογότυπο" : "Δημιουργία στο e-shop"}
        </button>
        {!showLogo && (
          <button className="underline" disabled={disabled || pending} onClick={() => setShowLogo(true)}>
            + λογότυπο
          </button>
        )}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span className="muted">ή είναι υπάρχων:</span>
        <select
          className="input h-8 w-48 text-xs"
          value={aliasId ?? ""}
          disabled={disabled || pending}
          onChange={(e) => setAliasId(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">— διάλεξε —</option>
          {manufacturers.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
        <button className="btn h-8 text-xs" disabled={disabled || pending || aliasId == null} onClick={alias}>
          Αντιστοίχιση «{hint.word}»
        </button>
      </div>
      {showLogo && (
        <div className="mt-2 rounded-md bg-white/60 p-2">
          <LogoPicker name={name.trim() || hint.name} context={context} aiAvailable={aiAvailable} selected={logo} onSelect={setLogo} disabled={disabled || pending} />
        </div>
      )}
      {msg && <div className={`mt-1 ${msg.tone === "error" ? "text-red-600" : msg.tone === "warn" ? "text-amber-700" : "text-emerald-700"}`}>{msg.text}</div>}
    </div>
  );
}

const AI_LABELS: Record<string, string> = {
  name: "Τίτλος",
  description: "Περιγραφή",
  meta_title: "Meta title",
  meta_description: "Meta description",
  meta_keyword: "Meta keywords",
  tag: "Tags",
  seo_keyword: "SEO URL",
  category_ids: "Κατηγορίες",
};

/** Same mapping as applyAi on the server (lib/work/compose.ts). */
function aiValues(ai: AiResult): ProductFieldsDraft {
  return {
    name: ai.name,
    description: ai.description_html,
    meta_title: ai.meta_title,
    meta_description: ai.meta_description,
    meta_keyword: ai.meta_keyword,
    tag: ai.tags,
    ...(ai.seo_keyword ? { seo_keyword: ai.seo_keyword } : {}),
    ...(ai.category_ids.length ? { category_ids: ai.category_ids } : {}),
  };
}

const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

/** Fallback when localStorage is unavailable (private mode). */
const memo = new Map<string, string>();

/** What this AI run cost, and whether the category list came from the cache (cheap) or was written to it. */
function AiCost({ u }: { u: NonNullable<AiResult["usage"]> }) {
  const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(".", ",")}k` : String(n));
  const title =
    `tokens — είσοδος: ${k(u.input)}, εγγραφή cache: ${k(u.cacheWrite)}, από cache: ${k(u.cacheRead)}, έξοδος: ${k(u.output)}` +
    (u.usd == null ? " (άγνωστη τιμή για αυτό το μοντέλο)" : "");
  return (
    <span className="muted text-xs tabular-nums" title={title}>
      · {u.usd == null ? "κόστος ;" : `$${u.usd.toFixed(3)}`}
      {u.provider === "vertex" ? " · Claude μέσω Google" : u.provider === "gemini" ? " · Gemini" : ""}
      {u.cacheRead > 0 ? " · κατηγορίες από cache ✓" : u.cacheWrite > 0 ? " · κατηγορίες γράφτηκαν στην cache" : ""}
    </span>
  );
}

/**
 * The AI proposes, the user decides: every AI value that differs from the current field, with
 * accept / reject. Rejections are remembered in this browser for this AI run only.
 */
function AiSuggestions({
  storageKey,
  ai,
  aiModel,
  current,
  catLabel,
  disabled,
  onAccept,
}: {
  storageKey: string;
  ai: AiResult;
  aiModel: string | null;
  current: ProductFieldsDraft;
  catLabel: (id: number) => string;
  disabled: boolean;
  onAccept: (patch: ProductFieldsDraft) => void;
}) {
  // localStorage via useSyncExternalStore: the server renders "nothing rejected", the browser its saved list, without a hydration mismatch.
  const raw = useSyncExternalStore(
    (cb) => {
      window.addEventListener("cartflow-ai-rejected", cb);
      return () => window.removeEventListener("cartflow-ai-rejected", cb);
    },
    () => {
      try {
        return localStorage.getItem(storageKey) ?? "[]";
      } catch {
        return memo.get(storageKey) ?? "[]";
      }
    },
    () => "[]",
  );
  const rejected = useMemo<string[]>(() => {
    try {
      return JSON.parse(raw);
    } catch {
      return [];
    }
  }, [raw]);
  const reject = (keys: string[]) => {
    const next = JSON.stringify([...new Set([...rejected, ...keys])]);
    try {
      localStorage.setItem(storageKey, next);
    } catch {
      memo.set(storageKey, next);
    }
    window.dispatchEvent(new Event("cartflow-ai-rejected"));
  };
  const vals = aiValues(ai);
  const pending = (Object.keys(vals) as (keyof ProductFieldsDraft)[]).filter(
    (k) => !rejected.includes(k) && JSON.stringify(vals[k] ?? null) !== JSON.stringify(current[k] ?? null),
  );
  const show = (k: keyof ProductFieldsDraft) => {
    const v = vals[k];
    if (k === "category_ids") return (v as number[]).map(catLabel).join(" · ");
    if (k === "description") return plain(String(v ?? ""));
    return String(v ?? "");
  };

  return (
    <div className="overflow-hidden rounded-xl border border-line">
      <div className="flex flex-wrap items-center gap-2 bg-primary-soft px-3 py-2 text-sm">
        <span className="font-semibold text-primary-text">✦ Προτάσεις AI</span>
        <span className="muted text-xs">{aiModel}</span>
        {ai.usage && <AiCost u={ai.usage} />}
        {pending.length > 1 && !disabled && (
          <span className="ml-auto flex gap-1">
            <button className="btn h-8 px-3 text-xs" onClick={() => reject(pending)}>
              Απόρριψη όλων
            </button>
            <button className="btn btn-primary h-8 px-3 text-xs" onClick={() => onAccept(Object.fromEntries(pending.map((k) => [k, vals[k]])))}>
              Αποδοχή όλων ({pending.length})
            </button>
          </span>
        )}
      </div>
      <div className="space-y-2 p-3 text-sm">
        {pending.length === 0 ? (
          <p className="muted text-xs">Τα πεδία συμφωνούν με την πρόταση του AI (ή απέρριψες τις διαφορές).</p>
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {pending.map((k) => (
              <li key={k} className="flex items-start gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-semibold tracking-wide uppercase muted">{AI_LABELS[k] ?? k}</div>
                  <div className="mt-0.5 line-clamp-3 break-words">{show(k) || <span className="muted">(κενό)</span>}</div>
                  {k !== "description" && k !== "category_ids" && current[k] != null && current[k] !== "" && (
                    <div className="mt-0.5 line-clamp-1 text-xs muted line-through">{String(current[k])}</div>
                  )}
                </div>
                {!disabled && (
                  <div className="flex shrink-0 gap-1">
                    <button className="btn h-8 px-2.5 text-xs" title="Απόρριψη" onClick={() => reject([k])}>
                      ✕
                    </button>
                    <button className="btn btn-primary h-8 px-2.5 text-xs" onClick={() => onAccept({ [k]: vals[k] })}>
                      ✓ Αποδοχή
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {ai.category_reason && <p className="text-xs muted">Κατηγορία: {ai.category_reason}</p>}
        {ai.warnings.length > 0 && (
          <ul className="list-disc pl-4 text-xs text-amber-700 dark:text-amber-300">
            {ai.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

