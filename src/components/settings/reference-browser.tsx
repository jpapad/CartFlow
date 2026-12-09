"use client";

import { useMemo, useState } from "react";
import { Badge } from "@/components/ui";
import type { ReferenceData } from "@/lib/opencart/types";

type Tab = "categories" | "manufacturers" | "tax" | "stock" | "languages" | "stores";
const MAX_ROWS = 300;

export function ReferenceBrowser({ data }: { data: ReferenceData }) {
  const [tab, setTab] = useState<Tab>("categories");
  const [q, setQ] = useState("");
  const [lang, setLang] = useState<number>(data.default_language_id ?? data.languages[0]?.language_id ?? 1);
  const needle = q.trim().toLocaleLowerCase("el-GR");
  const match = (s: string) => !needle || s.toLocaleLowerCase("el-GR").includes(needle);

  const cats = useMemo(
    () => data.categories.filter((c) => c.language_id === lang && (match(c.path) || String(c.category_id) === needle)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data.categories, lang, needle],
  );

  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: "categories", label: "Κατηγορίες", count: data.categories.filter((c) => c.language_id === lang).length },
    { id: "manufacturers", label: "Κατασκευαστές", count: data.manufacturers.length },
    { id: "tax", label: "Φορολογικές κλάσεις", count: data.tax_classes.length },
    { id: "stock", label: "Stock statuses", count: data.stock_statuses.filter((s) => s.language_id === lang).length },
    { id: "languages", label: "Γλώσσες", count: data.languages.length },
    { id: "stores", label: "Καταστήματα", count: data.stores.length },
  ];

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {tabs.map((t) => (
          <button key={t.id} className={tab === t.id ? "btn-primary" : "btn"} onClick={() => setTab(t.id)}>
            {t.label} <span className="opacity-70">{t.count}</span>
          </button>
        ))}
      </div>
      <div className="mb-3 flex gap-2">
        <input className="input max-w-sm" placeholder="Αναζήτηση…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input max-w-48" value={lang} onChange={(e) => setLang(Number(e.target.value))}>
          {data.languages.map((l) => (
            <option key={l.language_id} value={l.language_id}>
              {l.name} ({l.code}) {l.language_id === data.default_language_id ? "· default" : ""}
            </option>
          ))}
        </select>
      </div>

      <div className="max-h-[32rem] overflow-auto">
        {tab === "categories" && (
          <table className="table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Πλήρες path</th>
                <th>Status</th>
                <th>Stores</th>
              </tr>
            </thead>
            <tbody>
              {cats.slice(0, MAX_ROWS).map((c) => (
                <tr key={`${c.category_id}-${c.language_id}`}>
                  <td className="font-mono">{c.category_id}</td>
                  <td>{c.path}</td>
                  <td>{c.status ? <Badge tone="ok">on</Badge> : <Badge>off</Badge>}</td>
                  <td className="font-mono text-xs">{c.store_ids.join(",")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === "categories" && cats.length > MAX_ROWS && (
          <p className="muted mt-2 text-xs">Εμφανίζονται {MAX_ROWS} από {cats.length} — χρησιμοποίησε την αναζήτηση.</p>
        )}

        {tab === "manufacturers" && (
          <table className="table">
            <thead>
              <tr>
                <th>manufacturer_id</th>
                <th>Όνομα</th>
              </tr>
            </thead>
            <tbody>
              {data.manufacturers
                .filter((m) => match(m.name))
                .map((m) => (
                  <tr key={m.manufacturer_id}>
                    <td className="font-mono">{m.manufacturer_id}</td>
                    <td>{m.name}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}

        {tab === "tax" && (
          <table className="table">
            <thead>
              <tr>
                <th>tax_class_id</th>
                <th>Τίτλος</th>
                <th>Συντελεστές</th>
              </tr>
            </thead>
            <tbody>
              {data.tax_classes
                .filter((t) => match(t.title))
                .map((t) => (
                  <tr key={t.tax_class_id}>
                    <td className="font-mono">{t.tax_class_id}</td>
                    <td>{t.title}</td>
                    <td className="text-xs">
                      {t.rates.map((r) => `${r.name} (${r.type === "P" ? `${r.rate}%` : r.rate})`).join(", ") || "—"}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}

        {tab === "stock" && (
          <table className="table">
            <thead>
              <tr>
                <th>stock_status_id</th>
                <th>Όνομα</th>
              </tr>
            </thead>
            <tbody>
              {data.stock_statuses
                .filter((s) => s.language_id === lang && match(s.name))
                .map((s) => (
                  <tr key={s.stock_status_id}>
                    <td className="font-mono">{s.stock_status_id}</td>
                    <td>{s.name}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}

        {tab === "languages" && (
          <table className="table">
            <thead>
              <tr>
                <th>language_id</th>
                <th>Όνομα</th>
                <th>Code</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.languages.map((l) => (
                <tr key={l.language_id}>
                  <td className="font-mono">{l.language_id}</td>
                  <td>
                    {l.name} {l.language_id === data.default_language_id && <Badge tone="info">default</Badge>}
                  </td>
                  <td className="font-mono">{l.code}</td>
                  <td>{l.status ? <Badge tone="ok">on</Badge> : <Badge>off</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === "stores" && (
          <table className="table">
            <thead>
              <tr>
                <th>store_id</th>
                <th>Όνομα</th>
                <th>URL</th>
              </tr>
            </thead>
            <tbody>
              {data.stores.map((s) => (
                <tr key={s.store_id}>
                  <td className="font-mono">{s.store_id}</td>
                  <td>{s.name}</td>
                  <td className="text-xs">{s.url ?? "(default)"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
