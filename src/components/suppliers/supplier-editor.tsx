"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deleteSupplierAction, saveSupplierAction } from "@/app/actions/suppliers";
import { Notice } from "@/components/ui";
import type { SupplierProfile } from "@/lib/suppliers/schema";
import { PricingEditor } from "./pricing-editor";
import { TransformBuilder } from "./transform-builder";

type Option = { id: number; label: string };
export type EditorReference = {
  manufacturers: Option[];
  categories: Option[];
  taxClasses: Option[];
  stockStatuses: Option[];
};

export function SupplierEditor({
  initial,
  mode,
  reference,
}: {
  initial: SupplierProfile;
  mode: "create" | "update";
  reference: EditorReference | null;
}) {
  const router = useRouter();
  const [p, setP] = useState<SupplierProfile>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof SupplierProfile>(k: K, v: SupplierProfile[K]) => setP((prev) => ({ ...prev, [k]: v }));

  const save = () =>
    start(async () => {
      setMessage(null);
      const r = await saveSupplierAction(p, mode);
      if (r.ok) {
        setErrors({});
        setMessage({ tone: "ok", text: "Αποθηκεύτηκε." });
        if (mode === "create") router.push(`/suppliers/${r.data.id}`);
      } else {
        setErrors(r.fieldErrors ?? {});
        setMessage({ tone: "error", text: r.error });
      }
    });

  const remove = () => {
    if (!confirm(`Διαγραφή του προφίλ «${p.name}»; (Τοπικά μόνο — δεν αγγίζει το OpenCart.)`)) return;
    start(async () => {
      const r = await deleteSupplierAction(p.id);
      if (r.ok) router.push("/suppliers");
      else setMessage({ tone: "error", text: r.error });
    });
  };

  const err = (k: string) => (errors[k] ? <p className="mt-1 text-xs text-red-600">{errors[k]}</p> : null);

  const select = (key: "manufacturerId" | "defaultCategoryId" | "defaultTaxClassId" | "defaultStockStatusId", options: Option[] = []) => {
    const value = p[key];
    const missing = value != null && !options.some((o) => o.id === value);
    return (
      <select
        className="input"
        value={value ?? ""}
        onChange={(e) => set(key, e.target.value === "" ? null : Number(e.target.value))}
      >
        <option value="">— κανένα —</option>
        {missing && <option value={value!}>#{value} (δεν υπάρχει στο τρέχον cache)</option>}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label} · #{o.id}
          </option>
        ))}
      </select>
    );
  };

  return (
    <div className="space-y-6">
      <section className="card grid gap-4 md:grid-cols-2">
        <div>
          <label className="label">Όνομα</label>
          <input className="input" value={p.name} onChange={(e) => set("name", e.target.value)} />
          {err("name")}
        </div>
        <div>
          <label className="label">Slug (id)</label>
          <input
            className="input font-mono"
            value={p.id}
            disabled={mode === "update"}
            onChange={(e) => {
              const id = e.target.value.toLowerCase();
              setP((prev) => ({
                ...prev,
                id,
                imageSubfolder:
                  prev.imageSubfolder === `catalog/imports/${prev.id}` || prev.imageSubfolder === "catalog/imports/"
                    ? `catalog/imports/${id}`
                    : prev.imageSubfolder,
              }));
            }}
          />
          {err("id")}
        </div>
        <div>
          <label className="label">Κατασκευαστής</label>
          <select
            className="input mb-1"
            value={p.manufacturerSource}
            onChange={(e) => set("manufacturerSource", e.target.value as SupplierProfile["manufacturerSource"])}
          >
            <option value="fixed">Σταθερός (ο ίδιος για όλα τα προϊόντα)</option>
            <option value="title">Από τον τίτλο (τελευταία λέξη, π.χ. «… 6Κ MTX» → MTX)</option>
          </select>
          {select("manufacturerId", reference?.manufacturers)}
          <p className="muted mt-1 text-xs">
            {p.manufacturerSource === "title"
              ? "Ο παραπάνω χρησιμοποιείται μόνο όταν δεν βρεθεί κατασκευαστής στον τίτλο. Αν βρεθεί νέος, θα σου προτείνει δημιουργία στο e-shop."
              : "Μπαίνει σε όλα τα προϊόντα αυτού του προμηθευτή."}
          </p>
          {err("manufacturerId")}
          {p.manufacturerSource === "title" && (
            <AliasList
              aliases={p.manufacturerAliases}
              manufacturers={reference?.manufacturers ?? []}
              onChange={(a) => set("manufacturerAliases", a)}
            />
          )}
        </div>
        <div>
          <label className="label">Υποφάκελος εικόνων</label>
          <div className="flex items-center gap-1">
            <span className="muted font-mono text-sm">image/</span>
            <input className="input font-mono" value={p.imageSubfolder} onChange={(e) => set("imageSubfolder", e.target.value)} />
          </div>
          {err("imageSubfolder")}
        </div>
        <div className="md:col-span-2">
          <label className="label">Προεπιλεγμένη κατηγορία</label>
          {select("defaultCategoryId", reference?.categories)}
        </div>
        <div>
          <label className="label">Προεπιλεγμένη φορολογική κλάση (ΦΠΑ)</label>
          {select("defaultTaxClassId", reference?.taxClasses)}
          <p className={`mt-1 text-xs ${p.defaultTaxClassId ? "font-medium text-red-600" : "muted"}`}>
            {p.defaultTaxClassId
              ? "Προσοχή: με κλάση η τιμή αποθηκεύεται ΧΩΡΙΣ ΦΠΑ και το e-shop προσθέτει τους φόρους (και +2 € eco tax). Τα προϊόντα του e-shop δεν έχουν κλάση — άφησέ το «κανένα»."
              : "Άφησέ το «κανένα»: η τιμή αποθηκεύεται τελική, με ΦΠΑ, όπως όλα τα προϊόντα του e-shop."}
          </p>
        </div>
        <div>
          <label className="label">Προεπιλεγμένο stock status</label>
          {select("defaultStockStatusId", reference?.stockStatuses)}
        </div>
      </section>

      <section className="card space-y-4">
        <div>
          <h2 className="font-semibold">Κανόνας μετατροπής κωδικού αναζήτησης (searchQueryTransform)</h2>
          <p className="muted text-sm">
            Τα βήματα εφαρμόζονται με τη σειρά στον πλήρη κωδικό του καταλόγου. Το αποτέλεσμα χρησιμοποιείται <b>μόνο</b> για
            αναζήτηση στο site του προμηθευτή — στο OpenCart αποθηκεύεται πάντα ο πλήρης κωδικός.
          </p>
        </div>
        <TransformBuilder
          steps={p.searchTransform}
          onChange={(s) => set("searchTransform", s)}
          sampleCodes={p.sampleCodes}
          onSamplesChange={(c) => set("sampleCodes", c)}
          searchUrlTemplate={p.searchUrlTemplate}
          errors={errors}
        />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={p.transformVerified} onChange={(e) => set("transformVerified", e.target.checked)} />
          Επιβεβαιωμένος κανόνας (τον δοκίμασα με πραγματικούς κωδικούς στο site του προμηθευτή)
        </label>
      </section>

      <section className="card grid gap-4 md:grid-cols-2">
        <div className="md:col-span-2">
          <label className="label">URL αναζήτησης προμηθευτή (Φάση 3) — με {"{query}"}</label>
          <input
            className="input font-mono"
            placeholder="https://supplier.example/search?q={query}"
            value={p.searchUrlTemplate}
            onChange={(e) => set("searchUrlTemplate", e.target.value)}
          />
          {err("searchUrlTemplate")}
        </div>
        <div className="md:col-span-2 grid gap-3 md:grid-cols-2">
          <p className="muted text-xs md:col-span-2">
            CSS selectors του site του προμηθευτή (προαιρετικά). Κενά = αυτόματος εντοπισμός (JSON-LD, Open Graph, συνήθη
            e-shop). Συμπλήρωσέ τα μόνο αν ο αυτόματος δεν βρίσκει σωστά αποτελέσματα/εικόνες.
          </p>
          {(
            [
              ["resultLink", "Σύνδεσμοι αποτελεσμάτων αναζήτησης", "π.χ. .product-thumb .name a"],
              ["productTitle", "Τίτλος στη σελίδα προϊόντος", "π.χ. h1.product-title"],
              ["productDescription", "Περιγραφή στη σελίδα προϊόντος", "π.χ. #tab-description"],
              ["productImages", "Εικόνες στη σελίδα προϊόντος (img ή a)", "π.χ. .thumbnails a"],
              ["productPrice", "Τιμή στη σελίδα προϊόντος (για καταλόγους χωρίς τιμή)", "π.χ. .price-new"],
            ] as const
          ).map(([k, label, ph]) => (
            <div key={k}>
              <label className="label">{label}</label>
              <input
                className="input font-mono"
                placeholder={ph}
                value={p.scrape[k] ?? ""}
                onChange={(e) => set("scrape", { ...p.scrape, [k]: e.target.value })}
              />
              {err(`scrape.${k}`)}
            </div>
          ))}
        </div>
        <div>
          <label className="label">Κατάληξη τίτλου προϊόντος (Φάση 4)</label>
          <input
            className="input"
            placeholder="π.χ. TOBAKI"
            value={p.titleSuffix}
            onChange={(e) => set("titleSuffix", e.target.value)}
          />
          {err("titleSuffix")}
        </div>
        <div>
          <label className="label">Αρχική ποσότητα νέων προϊόντων</label>
          <input
            className="input"
            type="number"
            min={0}
            max={100000}
            value={p.defaultQuantity ?? 10}
            onChange={(e) => set("defaultQuantity", Math.max(0, Math.floor(Number(e.target.value) || 0)))}
          />
          <span className="muted text-xs">Με 0 το e-shop τα δείχνει «Εκτός αποθέματος».</span>
          {err("defaultQuantity")}
        </div>
        <div className="md:col-span-2 grid gap-3 rounded-xl border border-[var(--border)] p-4 sm:grid-cols-2">
          <div className="text-sm font-semibold sm:col-span-2">Ανάγνωση καταλόγου & κωδικοί</div>
          <label>
            <span className="label">Πώς είναι γραμμένος ο κατάλογος</span>
            <select className="input" value={p.detectMode} onChange={(e) => set("detectMode", e.target.value as SupplierProfile["detectMode"])}>
              <option value="table">Πίνακας με στήλες (Κωδικός | Περιγραφή ή Μοντέλο | Τιμή) — προτείνεται</option>
              <option value="pattern">Ελεύθερο κείμενο — εντοπισμός με μοτίβο (regex)</option>
            </select>
          </label>
          <label>
            <span className="label">Όταν η γραμμή έχει δύο τιμές, η τιμή του κανόνα είναι</span>
            <select className="input" value={p.pricePick} onChange={(e) => set("pricePick", e.target.value as SupplierProfile["pricePick"])}>
              <option value="last">η τελευταία στήλη (συνήθως ΛΙΑΝΙΚΗΣ)</option>
              <option value="first">η πρώτη στήλη (συνήθως ΧΟΝΔΡΙΚΗΣ)</option>
            </select>
          </label>
          <label className="flex items-start gap-2 text-sm sm:col-span-2">
            <input type="checkbox" className="mt-1" checked={p.ocCodePrefix} onChange={(e) => set("ocCodePrefix", e.target.checked)} />
            <span>
              Στο e-shop ο κωδικός περνάει με το πρόθεμα του τιμολογίου (π.χ. <code>501-TTG02</code> για τον κωδικό καταλόγου{" "}
              <code>TTG02</code>). Ο έλεγχος βρίσκει τον κωδικό με οποιοδήποτε πρόθεμα, και στα νέα προτείνεται το πρόθεμα της ίδιας οικογένειας.
            </span>
          </label>
        </div>
        <div className="md:col-span-2">
          <PricingEditor value={p.pricing} onChange={(v) => set("pricing", v)} />
          {err("pricing")}
        </div>
        <div className="md:col-span-2">
          <label className="label">Regex εντοπισμού κωδικών (μόνο για «ελεύθερο κείμενο»)</label>
          <input
            className="input font-mono"
            placeholder="π.χ. \b[A-Z]{2}\d{4}(?:-[A-Z0-9]+)?\b"
            value={p.codePattern}
            onChange={(e) => set("codePattern", e.target.value)}
          />
          {err("codePattern")}
        </div>
        <div className="md:col-span-2">
          <label className="label">Σημειώσεις</label>
          <textarea className="input min-h-20" value={p.notes} onChange={(e) => set("notes", e.target.value)} />
        </div>
      </section>

      {message && <Notice tone={message.tone}>{message.text}</Notice>}

      <div className="flex gap-2">
        <button className="btn-primary" disabled={pending} onClick={save}>
          {pending ? "Αποθήκευση…" : "Αποθήκευση προφίλ"}
        </button>
        {mode === "update" && (
          <button className="btn-danger ml-auto" disabled={pending} onClick={remove}>
            Διαγραφή προφίλ
          </button>
        )}
      </div>
    </div>
  );
}

/** Catalogue word → existing manufacturer (e.g. «TW» → TAIWAN). Saved with the profile. */
function AliasList({
  aliases,
  manufacturers,
  onChange,
}: {
  aliases: SupplierProfile["manufacturerAliases"];
  manufacturers: Option[];
  onChange: (a: SupplierProfile["manufacturerAliases"]) => void;
}) {
  const [word, setWord] = useState("");
  const [mid, setMid] = useState<number | null>(null);
  const label = (id: number) => manufacturers.find((m) => m.id === id)?.label ?? `#${id} (δεν υπάρχει στο cache)`;
  return (
    <div className="mt-3">
      <label className="label">Αντιστοιχίσεις λέξεων καταλόγου</label>
      {aliases.length > 0 && (
        <ul className="mb-2 space-y-1 text-sm">
          {aliases.map((a, i) => (
            <li key={`${a.word}-${i}`} className="flex items-center gap-2">
              <span className="font-mono">{a.word}</span> → <b>{label(a.manufacturerId)}</b>
              <button type="button" className="muted text-xs underline" onClick={() => onChange(aliases.filter((_, j) => j !== i))}>
                αφαίρεση
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <input className="input h-8 w-24 font-mono text-xs" placeholder="π.χ. TW" value={word} maxLength={40} onChange={(e) => setWord(e.target.value)} />
        <span>→</span>
        <select className="input h-8 text-xs" value={mid ?? ""} onChange={(e) => setMid(e.target.value ? Number(e.target.value) : null)}>
          <option value="">— κατασκευαστής —</option>
          {manufacturers.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn h-8 text-xs"
          disabled={!word.trim() || mid == null}
          onClick={() => {
            const w = word.trim();
            onChange([...aliases.filter((a) => a.word.toUpperCase() !== w.toUpperCase()), { word: w, manufacturerId: mid! }]);
            setWord("");
            setMid(null);
          }}
        >
          Προσθήκη
        </button>
      </div>
      <p className="muted mt-1 text-xs">Όταν ο κατάλογος γράφει συντομογραφία (π.χ. TW) για κατασκευαστή που υπάρχει ήδη. Μετά πάτα Αποθήκευση.</p>
    </div>
  );
}
