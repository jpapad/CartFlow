import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { PageTitle, Skeleton } from "@/components/ui";
import { PrintButton } from "@/components/reports/print-button";
import { athensDate, athensDateTime, reportFilter, sentReport } from "@/lib/reports/sent";

/** last part of each category path, without repeats («Καθρέπτες · Καθρέπτες» → «Καθρέπτες») */
function leafCategories(paths: string[]): string {
  const seen = new Map<string, string>();
  for (const p of paths) {
    const leaf = p.split(">").pop()!.replace(/\s+/g, " ").trim();
    const key = leaf.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    if (leaf && !seen.has(key)) seen.set(key, leaf);
  }
  return [...seen.values()].join(" · ");
}

const eur = (n: number | null) => (n == null ? "—" : `${n.toFixed(2).replace(".", ",")} €`);

function shiftDay(d: string, days: number): string {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

async function Report({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const sp = await searchParams;
  const filter = reportFilter(sp);
  const rows = sentReport(filter);
  const query = new URLSearchParams(
    filter.itemIds ? { items: filter.itemIds.join(",") } : { from: filter.from!, to: filter.to! },
  ).toString();
  const today = athensDate(new Date().toISOString());
  const activeN = rows.filter((r) => r.active).length;
  const suppliers = [...new Set(rows.map((r) => r.supplier))];
  const catalogues = [...new Set(rows.map((r) => r.catalogue))];
  const span = rows.length ? `${athensDateTime(rows[0].sentAt)} – ${athensDateTime(rows[rows.length - 1].sentAt)}` : "";

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end gap-3 print:hidden">
        <form className="flex flex-wrap items-end gap-2" action="/reports">
          <label className="text-sm">
            <span className="label">Από</span>
            <input className="input h-9" type="date" name="from" defaultValue={filter.from ?? ""} />
          </label>
          <label className="text-sm">
            <span className="label">Έως</span>
            <input className="input h-9" type="date" name="to" defaultValue={filter.to ?? ""} />
          </label>
          <button className="btn h-9">Εμφάνιση</button>
        </form>
        <div className="flex gap-1 text-sm">
          <Link className="btn h-9" href={`/reports?from=${today}&to=${today}`}>Σήμερα</Link>
          <Link className="btn h-9" href={`/reports?from=${shiftDay(today, -1)}&to=${shiftDay(today, -1)}`}>Χθες</Link>
          <Link className="btn h-9" href={`/reports?from=${shiftDay(today, -6)}&to=${today}`}>7 ημέρες</Link>
          <Link className="btn h-9" href={`/reports?from=${shiftDay(today, -29)}&to=${today}`}>30 ημέρες</Link>
        </div>
        <div className="ml-auto flex gap-2">
          <a className="btn" href={`/api/reports/sent?${query}`}>
            Excel (CSV)
          </a>
          <PrintButton />
        </div>
      </div>

      <article className="report">
        <header className="mb-4 border-b border-line pb-3">
          <h2 className="text-xl font-semibold">Αναφορά αποστολής προϊόντων — {filter.label}</h2>
          <div className="muted mt-1 text-sm">
            {rows.length === 0 ? (
              "Δεν στάλθηκαν προϊόντα σε αυτό το διάστημα."
            ) : (
              <>
                <b className="text-foreground">{rows.length}</b> προϊόντα · {activeN} ενεργά · {rows.length - activeN} ανενεργά · {span}
                <br />
                Προμηθευτής: {suppliers.join(", ")} · Κατάλογος: {catalogues.join(", ")}
              </>
            )}
          </div>
        </header>

        {rows.length > 0 && (
          <table className="w-full table-fixed border-collapse text-sm print:text-[9pt]">
            <colgroup>
              <col style={{ width: "3%" }} />
              <col style={{ width: "7%" }} />
              <col style={{ width: "12%" }} />
              <col style={{ width: "29%" }} />
              <col style={{ width: "8%" }} />
              <col style={{ width: "9%" }} />
              <col style={{ width: "13%" }} />
              <col style={{ width: "4%" }} />
              <col style={{ width: "8%" }} />
              <col style={{ width: "7%" }} />
            </colgroup>
            <thead>
              <tr className="border-b border-line text-left text-xs">
                <th className="py-1.5 pr-2">#</th>
                <th className="py-1.5 pr-2">Εικόνα</th>
                <th className="py-1.5 pr-2">Κωδικός</th>
                <th className="py-1.5 pr-2">Τίτλος</th>
                <th className="py-1.5 pr-2 text-right">Τιμή</th>
                <th className="py-1.5 pr-2">Κατασκ.</th>
                <th className="py-1.5 pr-2">Κατηγορία</th>
                <th className="py-1.5 pr-2 text-right">Ποσ.</th>
                <th className="py-1.5 pr-2">Κατάστ.</th>
                <th className="py-1.5 text-right">ID</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.itemId} className="border-b border-line align-top break-inside-avoid">
                  <td className="muted py-1.5 pr-2 tabular-nums">{i + 1}</td>
                  <td className="py-1.5 pr-2">
                    {r.imageId ? (
                      // eslint-disable-next-line @next/next/no-img-element -- local API image, printed as is
                      <img src={`/api/images/${r.imageId}`} alt="" className="size-12 rounded object-contain" />
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="py-1.5 pr-2 font-mono text-[11px] whitespace-nowrap">{r.model}</td>
                  <td className="py-1.5 pr-2">{r.name}</td>
                  <td className="py-1.5 pr-2 text-right whitespace-nowrap tabular-nums">{eur(r.finalPrice)}</td>
                  <td className="py-1.5 pr-2">{r.manufacturer ?? "—"}</td>
                  <td className="py-1.5 pr-2 text-xs" title={r.categories.join("\n")}>
                    {leafCategories(r.categories) || "—"}
                  </td>
                  <td className={`py-1.5 pr-2 text-right tabular-nums ${(r.quantity ?? 0) <= 0 ? "font-semibold text-red-600" : ""}`}>{r.quantity ?? "—"}</td>
                  <td className="py-1.5 pr-2 whitespace-nowrap">{r.active ? "Ενεργό" : "Ανενεργό"}</td>
                  <td className="muted py-1.5 text-right tabular-nums">{r.productId}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <footer className="muted mt-4 text-xs">
          Σύμφωνα με τα στοιχεία του CartFlow (αποστολές και αλλαγές που έγιναν από το CartFlow). Αλλαγές που έγιναν απευθείας στο admin του e-shop δεν
          εμφανίζονται. Τιμές τελικές, με ΦΠΑ. Δημιουργήθηκε {athensDateTime(new Date().toISOString())}.
        </footer>
      </article>
    </>
  );
}

export default function ReportsPage({ searchParams }: PageProps<"/reports">) {
  return (
    <>
      <div className="print:hidden">
        <PageTitle title="Αναφορές" subtitle="Ποια προϊόντα πέρασαν στο e-shop — για εκτύπωση ή αποθήκευση σε PDF." />
      </div>
      <Suspense fallback={<Skeleton lines={6} />}>
        <Report searchParams={searchParams} />
      </Suspense>
    </>
  );
}
