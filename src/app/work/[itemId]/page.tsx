import { hasBgModel } from "@/lib/images/bg-model";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { IconArrowLeft, IconArrowRight, IconExternal, IconImage } from "@/components/icons";
import { Badge, Notice, Skeleton } from "@/components/ui";
import { FieldsPanel } from "@/components/work/fields-panel";
import { ImagesPanel } from "@/components/work/images-panel";
import { SendPanel } from "@/components/work/send-panel";
import { SupplierPanel } from "@/components/work/supplier-panel";
import { WorkbenchSteps } from "@/components/work/workbench-steps";
import { aiConfigured, AI_MODEL } from "@/lib/ai/enrich";
import { listImages } from "@/lib/images/store";
import { getCachedReference } from "@/lib/opencart/reference-cache";
import { getItem, getScan } from "@/lib/scans/repository";
import { getSupplier } from "@/lib/suppliers/repository";
import { applyTransform } from "@/lib/suppliers/transform";
import { defaultLanguageId, initialFields, manufacturerHint, supplierPriceHint, vatPercent } from "@/lib/work/compose";
import { credentialEnvNames, hasCredentials } from "@/lib/suppliers/session";
import { describeRule, formatEur } from "@/lib/pricing";
import { getWork, listQueue } from "@/lib/work/repository";
import { localMatches } from "@/lib/opencart/shop-codes";

async function Bench({ params }: { params: Promise<{ itemId: string }> }) {
  await connection();
  const { itemId } = await params;
  const id = Number(itemId);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const item = getItem(id);
  if (!item) notFound();
  const scan = getScan(item.scanId)!;
  const profile = getSupplier(scan.supplierId)?.profile ?? null;
  const work = getWork(id);
  const images = listImages(id);
  const ref = getCachedReference()?.data ?? null;
  const lang = ref ? defaultLanguageId(ref) : 0;
  const fields = Object.keys(work.fields).length || !profile ? work.fields : initialFields(item, profile, ref, work.supplierPrice);
  const locked = work.sendStatus === "sent";
  const localHint = item.ocStatus === "unchecked" ? localMatches(item.code, !!profile?.ocCodePrefix) : [];

  // price from the supplier's page (used when the catalogue has none)
  const sp = work.supplierPrice;
  const spHint = profile ? supplierPriceHint(sp, profile, ref, fields.tax_class_id) : null;
  const spNote = !profile || !work.supplierUrl || spHint
    ? sp?.loginError ?? null
    : sp?.loginError
      ? sp.loginError
      : hasCredentials(profile)
        ? "Η σελίδα του προμηθευτή δεν έδειξε τιμή, ούτε με σύνδεση λογαριασμού."
        : `Η σελίδα του προμηθευτή δεν έδειξε τιμή. Συνήθως οι τιμές φαίνονται μόνο σε πελάτες με σύνδεση: πρόσθεσε στο .env.local τα ${credentialEnvNames(profile).user} και ${credentialEnvNames(profile).pass}, κάνε restart και ξαναδιάλεξε τη σελίδα στο βήμα «Προμηθευτής».`;
  const supplierPrice = spHint
    ? {
        // a shown price under a "net" rule is the wholesale price without VAT (confirmed for Ελευθέριου)
        label: `${spHint.raw} €${spHint.kind === "exTax" || profile?.pricing.priceType === "net" ? " χωρίς ΦΠΑ" : " με ΦΠΑ"}`,
        gross: spHint.gross,
        rule: profile ? describeRule(profile.pricing) : "",
        note: spNote,
        vatPct: profile?.pricing.vatPct ?? 24,
      }
    : spNote
      ? { label: null, gross: null, rule: "", note: spNote, vatPct: profile?.pricing.vatPct ?? 24 }
      : null;

  // previous / next product in the queue (not yet sent)
  // same catalogue only, so products of different PDFs never mix
  const open = listQueue().filter((q) => q.scanId === item.scanId && (q.sendStatus !== "sent" || q.itemId === id));
  const pos = open.findIndex((q) => q.itemId === id);
  const prev = pos > 0 ? open[pos - 1] : null;
  const next = pos >= 0 && pos < open.length - 1 ? open[pos + 1] : null;

  const reference = {
    categories: (ref?.categories ?? []).filter((c) => c.language_id === lang).map((c) => ({ id: c.category_id, label: c.path })),
    manufacturers: (ref?.manufacturers ?? []).map((m) => ({ id: m.manufacturer_id, label: m.name })),
    taxClasses: (ref?.tax_classes ?? []).map((t) => ({ id: t.tax_class_id, label: t.title, vat: vatPercent(ref, t.tax_class_id) })),
    stockStatuses: (ref?.stock_statuses ?? []).filter((s) => s.language_id === lang).map((s) => ({ id: s.stock_status_id, label: s.name })),
  };

  const approved = images.filter((i) => i.approved);
  const mainImage = approved[0] ?? null;
  const fieldsDone = !!(work.fields.name && work.fields.meta_title && (work.fields.category_ids ?? []).length);
  const done = [!!work.supplierUrl, approved.length > 0, fieldsDone, locked];
  const firstOpen = done.findIndex((d) => !d);
  const initialStep = locked ? 3 : firstOpen < 0 ? 3 : firstOpen;

  const status = locked ? (
    <Badge tone="ok" dot>
      Στάλθηκε · #{work.ocProductId}
    </Badge>
  ) : work.sendStatus === "error" ? (
    <Badge tone="error" dot>
      Σφάλμα αποστολής
    </Badge>
  ) : work.ready ? (
    <Badge tone="info" dot>
      Έτοιμο
    </Badge>
  ) : item.ocStatus === "new" ? (
    <Badge tone="ok" dot>
      Νέος κωδικός
    </Badge>
  ) : (
    <Badge tone="error" dot>
      {item.ocStatus}
    </Badge>
  );

  return (
    <>
      {/* top bar: back + prev/next product */}
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <Link href={`/work?scan=${scan.id}`} className="btn-ghost -ml-2">
          <IconArrowLeft width={16} height={16} /> Ουρά εργασίας
        </Link>
        <span className="truncate text-sm muted" title={scan.fileName}>
          · {scan.fileName}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {pos >= 0 && (
            <span className="muted text-sm tabular-nums">
              {pos + 1} / {open.length}
            </span>
          )}
          {prev ? (
            <Link href={`/work/${prev.itemId}`} className="btn" title={prev.code}>
              <IconArrowLeft width={16} height={16} /> Προηγούμενο
            </Link>
          ) : (
            <span className="btn opacity-40">
              <IconArrowLeft width={16} height={16} /> Προηγούμενο
            </span>
          )}
          {next ? (
            <Link href={`/work/${next.itemId}`} className="btn" title={next.code}>
              Επόμενο <IconArrowRight width={16} height={16} />
            </Link>
          ) : (
            <span className="btn opacity-40">
              Επόμενο <IconArrowRight width={16} height={16} />
            </span>
          )}
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_300px] 2xl:grid-cols-[250px_minmax(0,1fr)_300px]">
        {/* queue pane (wide screens): jump between products without leaving the bench */}
        <nav aria-label="Ουρά" className="hidden 2xl:sticky 2xl:top-24 2xl:block 2xl:max-h-[calc(100vh-7rem)] 2xl:self-start 2xl:overflow-y-auto">
          <div className="mb-2 flex items-baseline justify-between px-2">
            <span className="min-w-0 truncate text-sm font-semibold" title={scan.fileName}>
              {scan.fileName.replace(/\.pdf$/i, "")}
            </span>
            <span className="text-xs muted tabular-nums">{open.length}</span>
          </div>
          <ul className="space-y-0.5">
            {open.map((q) => {
              const on = q.itemId === id;
              const steps = [q.hasSupplierPage, q.imagesApproved > 0, q.hasAi, q.ready];
              return (
                <li key={q.itemId}>
                  <Link
                    href={`/work/${q.itemId}`}
                    aria-current={on ? "page" : undefined}
                    className={`block rounded-xl px-3 py-2 transition ${on ? "bg-selected shadow-[inset_3px_0_0_var(--primary)]" : "hover:bg-surface"}`}
                  >
                    <span className="flex items-center gap-2">
                      <span className={`font-mono text-[13px] font-medium ${on ? "text-primary-text" : ""}`}>{q.code}</span>
                      <span className="ml-auto flex gap-0.5" title="προμηθευτής · εικόνες · AI · έτοιμο">
                        {steps.map((d, i) => (
                          <span key={i} className={`size-1.5 rounded-full ${d ? "bg-emerald-500" : "bg-line-strong"}`} />
                        ))}
                      </span>
                    </span>
                    <span className="block truncate text-xs muted">{q.title || "—"}</span>
                    {q.sendStatus === "error" && <span className="text-[11px] text-red-600">σφάλμα αποστολής</span>}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="min-w-0 space-y-4">
          {!profile && <Notice tone="error">Ο προμηθευτής της σάρωσης δεν υπάρχει πια.</Notice>}
          {!ref && (
            <Notice tone="warn">
              Δεν υπάρχουν δεδομένα αναφοράς OpenCart — πήγαινε στη <Link href="/settings" className="underline">Σύνδεση OpenCart</Link> και πάτα «Ανανέωση».
            </Notice>
          )}
          {profile?.ocCodePrefix && !item.ocCode && !locked && (
            <Notice tone="warn">
              Λείπει ο πλήρης κωδικός e-shop (πρόθεμα τιμολογίου-{item.code}, π.χ. 501-TTG02). Συμπλήρωσέ τον στον πίνακα του καταλόγου πριν την αποστολή.
            </Notice>
          )}
          {item.ocStatus === "unchecked" && !locked && (
            <Notice tone="warn" title="Δεν έχει ελεγχθεί ακόμα στο e-shop">
              Μπήκε στην ουρά χωρίς σύνδεση. Δούλεψέ το κανονικά· πριν τη δημιουργία η εφαρμογή ελέγχει αν ο κωδικός υπάρχει — αν υπάρχει, δεν στέλνεται τίποτα.
              {localHint.length > 0 && (
                <>
                  {" "}
                  <b>
                    Η τοπική λίστα κωδικών λέει ότι μάλλον υπάρχει: {localHint.slice(0, 3).map((m) => `#${m.productId} ${m.model}`).join(", ")}.
                  </b>
                </>
              )}
            </Notice>
          )}
          {item.ocStatus !== "new" && item.ocStatus !== "unchecked" && !locked && (
            <Notice tone="error">Ο κωδικός δεν είναι επιβεβαιωμένα νέος — η αποστολή είναι κλειδωμένη. Κάνε νέο έλεγχο στον κατάλογο.</Notice>
          )}
          {locked && (
            <Notice tone="ok" title="Το προϊόν δημιουργήθηκε στο OpenCart (ανενεργό)">
              product_id {work.ocProductId} · Ενεργοποίησέ το από το admin όταν το ελέγξεις. Εδώ είναι πλέον μόνο για ανάγνωση.
            </Notice>
          )}

          <WorkbenchSteps
            itemId={id}
            initial={initialStep}
            steps={[
              {
                key: "supplier",
                title: "Προμηθευτής",
                hint: "Βρες το προϊόν στο site του προμηθευτή και διάλεξε το σωστό αποτέλεσμα.",
                done: done[0],
                content: profile ? (
                  <SupplierPanel
                    key="supplier"
                    itemId={id}
                    locked={locked}
                    defaultQuery={applyTransform(item.code, profile.searchTransform).output || item.code}
                    hasSearchUrl={!!profile.searchUrlTemplate}
                    work={work}
                  />
                ) : null,
              },
              {
                key: "images",
                title: "Εικόνες",
                hint: "Φέρε εικόνες από τον προμηθευτή ή επικόλλησε με Ctrl+V / Cmd+V και ενέκρινε όσες θα ανέβουν.",
                done: done[1],
                content: <ImagesPanel key="images" itemId={id} locked={locked} images={images} supplierImages={work.supplierImages} code={item.code} externalBg={!!process.env.CARTFLOW_BG_REMOVAL_URL?.trim()} aiBg={hasBgModel()} />,
              },
              {
                key: "texts",
                title: "Κείμενα & τιμή",
                hint: "Δημιούργησε κείμενα με AI ή γράψε τα, διάλεξε κατηγορία και τιμή, και πάτα «Αποθήκευση».",
                done: done[2],
                content: (
                  <FieldsPanel
                    key={`${work.aiAt ?? "none"}-${locked}`}
                    itemId={id}
                    locked={locked}
                    initial={fields}
                    ai={work.ai}
                    aiModel={work.aiModel}
                    aiAt={work.aiAt}
                    aiConfigured={aiConfigured()}
                    modelName={AI_MODEL}
                    reference={reference}
                    titleSuffix={profile?.titleSuffix ?? ""}
                    catalogueTitle={item.title}
                    cataloguePrice={item.priceRaw}
                    supplierPrice={supplierPrice}
                    manufacturerHint={profile ? manufacturerHint(item, profile, ref) : null}
                  />
                ),
              },
              {
                key: "send",
                title: "Αποστολή",
                hint: "Δες τι ακριβώς θα γραφτεί, κάνε dry-run και δημιούργησε το προϊόν (ανενεργό).",
                done: done[3],
                content: (
                  <SendPanel
                    key="send"
                    itemId={id}
                    locked={locked}
                    ready={work.ready}
                    sendStatus={work.sendStatus}
                    sendError={work.sendError}
                    ocProductId={work.ocProductId}
                    catalogueTitle={item.title}
                    supplierTitle={work.supplierTitle}
                    ai={work.ai}
                  />
                ),
              },
            ]}
          />
        </div>

        {/* summary */}
        <aside className="space-y-4 xl:sticky xl:top-24 xl:self-start">
          <div className="card overflow-hidden p-0">
            <div className="flex aspect-square items-center justify-center border-b border-line bg-white">
              {mainImage ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`/api/images/${mainImage.id}?v=proc&k=${mainImage.bytes}`} alt="" className="size-full object-contain" />
              ) : (
                <div className="flex flex-col items-center gap-2 text-black/30">
                  <IconImage width={40} height={40} strokeWidth={1.2} />
                  <span className="text-xs">χωρίς εγκεκριμένη εικόνα</span>
                </div>
              )}
            </div>
            <div className="space-y-3 p-4">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-lg font-semibold tracking-tight">{item.ocCode ?? item.code}</div>
                  {item.ocCode && item.ocCode !== item.code && <div className="muted font-mono text-[11px]">κατάλογος: {item.code}</div>}
                  <div className="muted text-xs">{profile?.name ?? scan.supplierId}</div>
                </div>
                {status}
              </div>
              <div className="text-sm leading-snug font-medium">{work.fields.name || item.title || "—"}</div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
                <dt className="muted">Κατάλογος</dt>
                <dd className="truncate">
                  <Link href={`/scans/${scan.id}`} className="hover:underline">
                    {scan.fileName}
                  </Link>
                  {item.pages.length > 0 && <span className="muted"> · σελ. {item.pages.join(", ")}</span>}
                </dd>
                <dt className="muted">Τίτλος PDF</dt>
                <dd>{item.title || "—"}</dd>
                {item.priceRaw && (
                  <>
                    <dt className="muted">Τιμή PDF</dt>
                    <dd>{item.priceRaw}</dd>
                  </>
                )}
                {spHint && (
                  <>
                    <dt className="muted">Τιμή προμηθ.</dt>
                    <dd>
                      {spHint.raw} €{spHint.kind === "exTax" || profile?.pricing.priceType === "net" ? " χ. ΦΠΑ" : ""} → {formatEur(spHint.gross)}
                    </dd>
                  </>
                )}
                {work.fields.price != null && (
                  <>
                    <dt className="muted">Τιμή OC</dt>
                    <dd>
                      {work.fields.price.toFixed(2)} {work.fields.tax_class_id ? "χωρίς ΦΠΑ (+ φόροι κλάσης)" : "τελική, με ΦΠΑ"}
                    </dd>
                  </>
                )}
                <dt className="muted">Εικόνες</dt>
                <dd>{approved.length} εγκεκριμένες</dd>
              </dl>
              {work.supplierUrl && (
                <a href={work.supplierUrl} target="_blank" rel="noreferrer noopener" className="btn w-full">
                  Σελίδα προμηθευτή <IconExternal width={14} height={14} />
                </a>
              )}
            </div>
          </div>
          {item.context && (
            <div className="card p-4">
              <div className="label">Κείμενο στον κατάλογο</div>
              <p className="muted line-clamp-6 text-xs leading-relaxed">{item.context}</p>
            </div>
          )}
        </aside>
      </div>
    </>
  );
}

export default function WorkItemPage({ params }: PageProps<"/work/[itemId]">) {
  return (
    <Suspense fallback={<Skeleton lines={10} />}>
      <Bench params={params} />
    </Suspense>
  );
}
