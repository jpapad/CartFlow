"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { creditStatusAction, inspectKeyFileAction, saveProviderAction, setCreditBalanceAction, testVertexAction, type AiMeter } from "@/app/actions/credit";
import type { CreditStatus } from "@/lib/ai/spend";

/** fired after every AI run, so the meter counts down without a page reload */
export const CREDIT_EVENT = "cartflow:credit";

/** balance owner: Anthropic, or Google Cloud (Claude on Vertex + Gemini share it) */
type W = "anthropic" | "vertex";
type P = "anthropic" | "vertex" | "gemini";
const PROVIDER_LABEL: Record<P, string> = { anthropic: "Claude (Anthropic)", gemini: "Gemini (Google)", vertex: "Claude μέσω Google" };
const usd = (n: number) => `$${n.toFixed(2).replace(".", ",")}`;
const NAME: Record<W, string> = { anthropic: "Anthropic", vertex: "Google Cloud" };

/**
 * Top bar: AI credit left on the provider that runs the requests (balance typed from its console −
 * what CartFlow spent since) and roughly how many products it still covers. Red when about to run out.
 * The popover also chooses the provider (Anthropic API or Google Vertex AI).
 */
export function CreditMeter() {
  const pathname = usePathname();
  const [m, setM] = useState<AiMeter | null>(null);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const r = await creditStatusAction();
    if (r.ok) setM(r.data);
  }, []);

  // re-read on every page change (the server action answers asynchronously → setState in the callback)
  useEffect(() => {
    let alive = true;
    void creditStatusAction().then((r) => {
      if (alive && r.ok) setM(r.data);
    });
    return () => {
      alive = false;
    };
  }, [pathname]);
  useEffect(() => {
    const on = () => void load();
    window.addEventListener(CREDIT_EVENT, on);
    return () => window.removeEventListener(CREDIT_EVENT, on);
  }, [load]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  if (!m) return null;
  const st = m[m.wallet];
  const set = st.remaining != null;
  const pct = set && st.balance ? Math.max(0, Math.min(1, st.remaining! / st.balance)) : 0;
  const tone = !set ? "" : st.low ? "border-red-500/60 bg-red-50 text-red-700 dark:bg-red-500/10 dark:text-red-300" : "";
  const bar = st.low ? "bg-red-500" : pct < 0.5 ? "bg-amber-400" : "bg-emerald-500";

  return (
    <div className="relative" ref={box}>
      <button
        className={`flex h-10 items-center gap-2 rounded-xl border border-line px-3 text-xs ${tone}`}
        onClick={() => setOpen((o) => !o)}
        title={`Υπόλοιπο AI — ${PROVIDER_LABEL[m.active]} (εκτίμηση)`}
      >
        {m.wallet === "vertex" && (
          <span className="rounded bg-blue-600 px-1 text-[10px] font-semibold text-white">{m.active === "gemini" ? "Gemini" : "G"}</span>
        )}
        {set ? (
          <>
            <span className="font-medium tabular-nums">{usd(st.remaining!)}</span>
            <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-black/10 sm:block dark:bg-white/15">
              <span className={`block h-full ${bar}`} style={{ width: `${pct * 100}%` }} />
            </span>
            {st.productsLeft != null && <span className="hidden tabular-nums opacity-80 md:inline">~{st.productsLeft} προϊόντα</span>}
            {st.low && <span className="font-semibold">· τελειώνει</span>}
          </>
        ) : (
          <span className="muted">Υπόλοιπο AI: όρισέ το</span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 z-40 mt-2 max-h-[80vh] w-96 space-y-4 overflow-y-auto rounded-xl border border-line bg-background p-4 text-sm shadow-lg">
          <ProviderBox m={m} onChange={setM} />
          <Balance m={m} p="anthropic" onChange={setM} />
          <Balance m={m} p="vertex" onChange={setM} />
          <p className="muted text-xs">
            Ούτε η Anthropic ούτε η Google δίνουν το υπόλοιπο μέσω API. Γράψε αυτό που βλέπεις στην κονσόλα τους και το CartFlow
            αφαιρεί το κόστος κάθε κλήσης AI που κάνει (εκτίμηση από τους τιμοκαταλόγους τους). Ξαναπέρασέ το κάθε τόσο.
          </p>
        </div>
      )}
    </div>
  );
}

function ProviderBox({ m, onChange }: { m: AiMeter; onChange: (m: AiMeter) => void }) {
  const [provider, setProvider] = useState<P>(m.settings.provider);
  const [project, setProject] = useState(m.settings.vertexProject);
  const [region, setRegion] = useState(m.settings.vertexRegion);
  const [keyFile, setKeyFile] = useState(m.settings.vertexKeyFile);
  const [geminiModel, setGeminiModel] = useState(m.settings.geminiModel);
  const [keyInfo, setKeyInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const dirty =
    provider !== m.settings.provider ||
    project.trim() !== m.settings.vertexProject ||
    region.trim() !== m.settings.vertexRegion ||
    keyFile.trim() !== m.settings.vertexKeyFile ||
    geminiModel !== m.settings.geminiModel;
  const google = provider !== "anthropic";
  const input = { provider, vertexProject: project, vertexRegion: region, vertexKeyFile: keyFile, geminiModel };

  // pasted path → show which project / service account the key is for, and fill the project id
  const checkKey = async (f: string) => {
    if (!f.trim()) return setKeyInfo(null);
    const r = await inspectKeyFileAction(f);
    if (!r.ok) return setKeyInfo(`✗ ${r.error}`);
    setKeyInfo(`✓ Κλειδί για το project ${r.data.projectId}${r.data.email ? ` (${r.data.email})` : ""}`);
    if (!project.trim()) setProject(r.data.projectId);
  };

  const save = async () => {
    setBusy("save");
    const r = await saveProviderAction(input);
    setBusy(null);
    if (!r.ok) return setNote({ ok: false, text: r.error });
    setProject(r.data.settings.vertexProject);
    onChange(r.data);
    setNote({ ok: true, text: `Αποθηκεύτηκε — το AI τρέχει τώρα με ${PROVIDER_LABEL[provider]}.` });
  };
  const test = async () => {
    setBusy("test");
    setNote(null);
    const r = await testVertexAction(input);
    setBusy(null);
    window.dispatchEvent(new Event(CREDIT_EVENT));
    setNote(r.ok ? { ok: true, text: `Η σύνδεση με τη Google δουλεύει (${r.data.model}).` } : { ok: false, text: r.error });
  };

  return (
    <div className="space-y-2">
      <div className="font-semibold">Πάροχος AI</div>
      <div className="flex gap-2">
        {(["anthropic", "gemini", "vertex"] as const).map((p) => (
          <button
            key={p}
            className={`h-9 flex-1 rounded-lg border px-1 text-xs leading-tight ${provider === p ? "border-blue-600 bg-blue-600 text-white" : "border-line"}`}
            onClick={() => setProvider(p)}
          >
            {PROVIDER_LABEL[p]}
          </button>
        ))}
      </div>
      {google && (
        <div className="space-y-2 text-xs">
          {provider === "gemini" && (
            <label className="block">
              <span className="muted">Μοντέλο Gemini</span>
              <select className="input mt-1 w-full" value={geminiModel} onChange={(e) => setGeminiModel(e.target.value)}>
                {m.geminiModels.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {provider === "vertex" && (
            <p className="muted">Το Claude στο Google χρειάζεται εγκεκριμένο quota από τη Google για το project.</p>
          )}
          <label className="block">
            <span className="muted">Αρχείο κλειδιού Google (.json) — πλήρης διαδρομή</span>
            <input
              className="input mt-1 w-full font-mono"
              placeholder="/Users/…/κλειδί.json"
              value={keyFile}
              onChange={(e) => setKeyFile(e.target.value)}
              onBlur={() => void checkKey(keyFile)}
            />
            {keyInfo && <span className={`mt-1 block ${keyInfo.startsWith("✓") ? "text-emerald-700 dark:text-emerald-400" : "text-red-600"}`}>{keyInfo}</span>}
          </label>
          <label className="block">
            <span className="muted">Google Cloud Project ID {keyFile.trim() ? "(συμπληρώνεται από το κλειδί)" : ""}</span>
            <input className="input mt-1 w-full font-mono" placeholder="π.χ. my-project-123456" value={project} onChange={(e) => setProject(e.target.value)} />
          </label>
          <label className="block">
            <span className="muted">Περιοχή</span>
            <input className="input mt-1 w-full font-mono" value={region} onChange={(e) => setRegion(e.target.value)} />
          </label>
          <p className="muted">
            Το CartFlow κρατά μόνο τη διαδρομή του αρχείου· το κλειδί διαβάζεται από τον server και δεν φτάνει ποτέ στον browser.
            Χωρίς αρχείο χρησιμοποιείται η σύνδεση gcloud του Mac.
            {m.anthropicKey ? " Αν η Google αρνηθεί ή τελειώσουν τα credits, το CartFlow συνεχίζει αυτόματα με την Anthropic." : ""}
          </p>
        </div>
      )}
      <div className="flex gap-2">
        {google && (
          <button className="btn h-8 flex-1 text-xs" disabled={!!busy || !project.trim()} onClick={test} title="Ένα μικρό αίτημα στη Google (κοστίζει κλάσμα του cent)">
            {busy === "test" ? "Δοκιμή…" : "Δοκιμή σύνδεσης"}
          </button>
        )}
        <button className="btn-primary h-8 flex-1 text-xs" disabled={!!busy || !dirty} onClick={save}>
          {busy === "save" ? "…" : "Αποθήκευση"}
        </button>
      </div>
      {note && <div className={`text-xs ${note.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600"}`}>{note.text}</div>}
    </div>
  );
}

function Balance({ m, p, onChange }: { m: AiMeter; p: W; onChange: (m: AiMeter) => void }) {
  const st: CreditStatus = m[p];
  const [value, setValue] = useState(st.remaining != null ? String(st.remaining).replace(".", ",") : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = st.remaining != null;
  const active = m.wallet === p;
  if (p === "vertex" && !m.settings.vertexProject && !set) return null;

  const save = async () => {
    const n = Number(value.replace(/[$\s]/g, "").replace(",", "."));
    if (!Number.isFinite(n)) return setError("Δώσε ένα ποσό σε δολάρια, π.χ. 25,40.");
    setBusy(true);
    const r = await setCreditBalanceAction(n, p);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    onChange(r.data);
    setError(null);
  };

  return (
    <div className={`space-y-2 rounded-lg border p-3 ${active ? "border-blue-600/50" : "border-line opacity-80"}`}>
      <div className="flex items-center justify-between">
        <span className="font-semibold">Υπόλοιπο {NAME[p]}</span>
        {active && <span className="text-[10px] uppercase text-blue-600">σε χρήση</span>}
      </div>
      {set && (
        <div className="space-y-1 text-xs">
          <div>
            Απομένουν περίπου <b className="tabular-nums">{usd(st.remaining!)}</b> από {usd(st.balance!)}
            {st.productsLeft != null && <> — φτάνουν για <b>~{st.productsLeft} προϊόντα</b> ακόμα</>}.
          </div>
          <div className="muted">
            Ξοδεύτηκαν {usd(st.spentSince)} από {new Date(st.setAt!).toLocaleDateString("el-GR")}
            {st.perProduct != null && <> · μέσος όρος {`$${st.perProduct.toFixed(3)}`} ανά προϊόν</>}.
            {st.unpriced > 0 && <> {st.unpriced} κλήσεις με μοντέλο χωρίς γνωστή τιμή δεν μετρήθηκαν.</>}
          </div>
          {st.low && (
            <div className="rounded-lg bg-red-50 p-2 text-red-700 dark:bg-red-500/10 dark:text-red-300">
              Το υπόλοιπο τελειώνει{st.productsLeft != null ? <> — έχεις ακόμα περίπου {st.productsLeft} προϊόντα</> : null}.
              {p === "anthropic" ? " Γέμισε credits στο Claude Console και πέρασε εδώ το νέο υπόλοιπο." : " Έλεγξε τα credits στο Google Cloud → Billing."}
            </div>
          )}
        </div>
      )}
      <div className="flex gap-2">
        <input
          className="input flex-1 tabular-nums"
          inputMode="decimal"
          placeholder={p === "vertex" ? "υπόλοιπο credits σε $, π.χ. 285" : "π.χ. 25,40"}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void save()}
        />
        <button className="btn-primary" disabled={busy || !value.trim()} onClick={save}>
          {busy ? "…" : "Ορισμός"}
        </button>
      </div>
      {error && <div className="text-xs text-red-600">{error}</div>}
      <a
        className="text-xs text-blue-600 underline"
        href={p === "anthropic" ? "https://platform.claude.com/spending/billing" : "https://console.cloud.google.com/billing/credits"}
        target="_blank"
        rel="noreferrer noopener"
      >
        {p === "anthropic" ? "Άνοιγμα Claude Console → Billing ↗" : "Άνοιγμα Google Cloud → Billing → Credits ↗"}
      </a>
    </div>
  );
}
