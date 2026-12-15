import "server-only";
import { getDb } from "@/lib/db";
import { getBridgeConfigStatus } from "@/lib/env";
import { getCachedReference } from "@/lib/opencart/reference-cache";
import { getItem, listItems, listScans } from "@/lib/scans/repository";
import { buildResults } from "@/lib/scans/results";
import { nameKey } from "@/lib/suppliers/manufacturer";
import { getSupplier, listSuppliers } from "@/lib/suppliers/repository";
import { manufacturerHint } from "@/lib/work/compose";
import { listQueue } from "@/lib/work/repository";

/**
 * «Σήμερα»: everything on the home page, computed from the local database only
 * (no call to the shop). Each inbox entry is something that needs a decision, with the link that resolves it.
 */

export type InboxEntry = {
  key: string;
  tone: "warn" | "info" | "error" | "ok";
  glyph: string;
  title: string;
  sub: string;
  href: string;
  cta: string;
};

export type Activity = { key: string; text: string; at: string; tone: "ok" | "info" | "warn" | "error" };

export type Today = {
  inbox: InboxEntry[];
  flow: { sent: number; ready: number; working: number; needsYou: number };
  activity: Activity[];
  status: { bridge: boolean; host: string | null; refAt: string | null };
  queueOpen: number;
};

const LARGE_PCT = 30; // same threshold as the confirmation dialog's ⚠

export function getToday(): Today {
  const bridge = getBridgeConfigStatus();
  const cached = getCachedReference();
  const ref = cached?.data ?? null;
  const suppliers = listSuppliers();
  const scans = listScans();
  const queue = listQueue();
  const inbox: InboxEntry[] = [];

  // 0) setup gaps come first: nothing else works without them
  if (!bridge.configured)
    inbox.push({ key: "setup-bridge", tone: "error", glyph: "!", title: "Η σύνδεση με το e-shop δεν είναι ρυθμισμένη", sub: "Χωρίς τη γέφυρα δεν γίνεται έλεγχος κωδικών ούτε αποστολή.", href: "/settings", cta: "Ρύθμιση" });
  else if (!ref)
    inbox.push({ key: "setup-ref", tone: "warn", glyph: "↻", title: "Λείπουν τα δεδομένα αναφοράς", sub: "Κατηγορίες, κατασκευαστές και ΦΠΑ από το e-shop.", href: "/settings", cta: "Λήψη" });
  for (const sup of suppliers) {
    const p = sup.profile;
    const missing = [!p.searchUrlTemplate && "URL αναζήτησης"].filter(Boolean);
    if (missing.length)
      inbox.push({
        key: `setup-${p.id}`,
        tone: "info",
        glyph: "⚙",
        title: `Ρύθμιση προμηθευτή ${p.name}`,
        sub: `Λείπει: ${missing.join(", ")}. Χωρίς αυτό δεν βρίσκονται αυτόματα κείμενα και εικόνες.`,
        href: `/suppliers/${p.id}`,
        cta: "Ρύθμιση",
      });
  }

  const open = queue.filter((q) => q.sendStatus !== "sent" && q.sendStatus !== "sending");

  // 1) new manufacturers needed by queued products
  const mfr = new Map<string, { name: string; count: number; itemId: number; supplier: string }>();
  for (const q of open) {
    const profile = getSupplier(q.supplierId)?.profile;
    if (!profile || profile.manufacturerSource !== "title") continue;
    const item = getItem(q.itemId);
    const hint = item && manufacturerHint(item, profile, ref);
    if (hint?.kind !== "new") continue;
    const k = nameKey(hint.name);
    const cur = mfr.get(k);
    if (cur) cur.count++;
    else mfr.set(k, { name: hint.name, count: 1, itemId: q.itemId, supplier: profile.name });
  }
  for (const [k, m] of mfr)
    inbox.push({
      key: `mfr-${k}`,
      tone: "warn",
      glyph: m.name.slice(0, 1).toUpperCase(),
      title: `Νέος κατασκευαστής «${m.name}»`,
      sub: `Δεν υπάρχει στο e-shop · ${m.count === 1 ? "τον χρειάζεται 1 προϊόν" : `τον χρειάζονται ${m.count} προϊόντα`} (${m.supplier}) · δημιουργία με λογότυπο από την οθόνη του προϊόντος`,
      href: `/work/${m.itemId}`,
      cta: "Δημιουργία",
    });

  // 2) per catalogue: uncertain codes, price differences, missing shop codes, unchecked lines
  for (const s of scans) {
    const items = listItems(s.id);
    if (!items.length) continue;
    const sp = getSupplier(s.supplierId)?.profile;
    const rows = buildResults(items, sp?.pricing ?? null, ref, !!sp?.ocCodePrefix);
    const live = rows.filter((r) => r.decision === "none" && r.sendStatus !== "sent");

    const uncertain = live.filter((r) => r.group === "uncertain" && r.ocStatus !== "unchecked");
    if (uncertain.length) {
      const multi = uncertain.find((r) => r.matches.length > 1);
      const near = uncertain.find((r) => r.matches.length === 1 && r.matches[0].model !== r.code);
      const ex = multi
        ? ` · π.χ. ${multi.code}: ${multi.matches.length} προϊόντα με τον ίδιο κωδικό`
        : near
          ? ` · π.χ. ${near.code} ↔ ${near.matches[0].model}`
          : "";
      inbox.push({
        key: `unc-${s.id}`,
        tone: "warn",
        glyph: "?",
        title: `${uncertain.length} ${uncertain.length === 1 ? "αβέβαιος κωδικός" : "αβέβαιοι κωδικοί"}`,
        sub: `${s.supplierName} · ${s.fileName}${ex}`,
        href: `/scans/${s.id}?tab=uncertain`,
        cta: "Απόφαση",
      });
    }

    const diffs = live.filter(
      (r) =>
        r.priceTarget && r.diff != null && Math.abs(r.diff) >= 0.01 && !["applied", "applying", "undoing"].includes(r.lastChange?.status ?? ""),
    );
    if (diffs.length) {
      const large = diffs.filter((r) => Math.abs(r.diffPct ?? 0) >= LARGE_PCT).length;
      inbox.push({
        key: `price-${s.id}`,
        tone: "info",
        glyph: "€",
        title: `${diffs.length} ${diffs.length === 1 ? "τιμή διαφέρει" : "τιμές διαφέρουν"} από το e-shop`,
        sub: `${s.supplierName} · υπάρχοντα προϊόντα${large ? ` · ${large} με αλλαγή πάνω από ${LARGE_PCT}%` : ""} · δες παλιά → νέα τιμή πριν εφαρμόσεις`,
        href: `/scans/${s.id}?tab=diff`,
        cta: "Προβολή διαφορών",
      });
    }

    const missing = rows.filter((r) => r.selected && r.sendStatus !== "sent" && r.group === "new" && !r.shopCodeSet && r.shopCode && r.shopCode !== r.code);
    if (missing.length)
      inbox.push({
        key: `code-${s.id}`,
        tone: "info",
        glyph: "#",
        title: `${missing.length} ${missing.length === 1 ? "προϊόν" : "προϊόντα"} χωρίς επιβεβαιωμένο κωδικό e-shop`,
        sub: `${s.supplierName} · προτείνεται πρόθεμα (π.χ. ${missing[0].code} → ${missing[0].shopCode})`,
        href: `/scans/${s.id}?tab=new`,
        cta: "Συμπλήρωση",
      });

    if (bridge.configured && s.counts.unchecked > 0)
      inbox.push({
        key: `chk-${s.id}`,
        tone: "info",
        glyph: "✓",
        title: `${s.counts.unchecked} γραμμές δεν έχουν ελεγχθεί στο e-shop`,
        sub: `${s.supplierName} · ${s.fileName}`,
        href: `/scans/${s.id}`,
        cta: "Έλεγχος",
      });
  }

  // 3) the work queue
  const errors = open.filter((q) => q.sendStatus === "error");
  if (errors.length)
    inbox.push({
      key: "send-errors",
      tone: "error",
      glyph: "!",
      title: `${errors.length} ${errors.length === 1 ? "αποστολή απέτυχε" : "αποστολές απέτυχαν"}`,
      sub: errors[0].sendError ?? errors[0].code,
      href: errors.length === 1 ? `/work/${errors[0].itemId}` : "/work",
      cta: "Προβολή",
    });
  const ready = open.filter((q) => q.ready && q.sendStatus !== "error");
  if (ready.length)
    inbox.push({
      key: "ready",
      tone: "ok",
      glyph: "↑",
      title: `${ready.length} ${ready.length === 1 ? "προϊόν έτοιμο" : "προϊόντα έτοιμα"} για αποστολή`,
      sub: "Δημιουργούνται στο e-shop ως ανενεργά — τα ενεργοποιείς εσύ.",
      href: "/work",
      cta: "Αποστολή",
    });

  const working = open.filter((q) => !q.ready && q.sendStatus !== "error").length;
  const sent = queue.filter((q) => q.sendStatus === "sent").length;

  return {
    inbox,
    flow: { sent, ready: ready.length, working, needsYou: inbox.filter((i) => i.key !== "ready").length },
    activity: recentActivity(),
    status: { bridge: bridge.configured, host: bridge.configured ? bridge.host : null, refAt: cached?.fetchedAt ?? null },
    queueOpen: open.length,
  };
}

function recentActivity(limit = 8): Activity[] {
  const db = getDb();
  const out: Activity[] = [];
  // Bulk actions → one line per session (events less than 20 minutes apart), not one per product.
  const sessions = (key: string, sql: string, text: (n: number) => string, tone: Activity["tone"]) => {
    const times = (db.prepare(sql).all() as { at: string }[]).map((r) => r.at).sort().reverse();
    let i = 0;
    while (i < times.length && out.length < 200) {
      const last = times[i];
      let j = i;
      while (j + 1 < times.length && Date.parse(times[j]) - Date.parse(times[j + 1]) < 20 * 60_000) j++;
      out.push({ key: `${key}${last}`, text: text(j - i + 1), at: last, tone });
      i = j + 1;
      if (out.length > limit * 4) break;
    }
  };
  const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
  sessions(
    "s",
    `SELECT sent_at AS at FROM item_work WHERE send_status = 'sent' AND sent_at IS NOT NULL ORDER BY sent_at DESC LIMIT 2000`,
    (n) => `${plural(n, "προϊόν δημιουργήθηκε", "προϊόντα δημιουργήθηκαν")} στο e-shop`,
    "ok",
  );
  sessions(
    "a",
    `SELECT created_at AS at FROM status_changes WHERE status = 'applied' AND to_status = 1 ORDER BY id DESC LIMIT 2000`,
    (n) => plural(n, "ενεργοποίηση", "ενεργοποιήσεις"),
    "ok",
  );
  sessions(
    "d",
    `SELECT created_at AS at FROM status_changes WHERE status = 'applied' AND to_status = 0 ORDER BY id DESC LIMIT 2000`,
    (n) => plural(n, "απενεργοποίηση", "απενεργοποιήσεις"),
    "warn",
  );
  sessions(
    "q",
    `SELECT created_at AS at FROM quantity_changes WHERE status = 'applied' ORDER BY id DESC LIMIT 2000`,
    (n) => plural(n, "αλλαγή ποσότητας", "αλλαγές ποσότητας"),
    "info",
  );
  sessions(
    "t",
    `SELECT created_at AS at FROM tax_fixes WHERE status = 'applied' ORDER BY id DESC LIMIT 2000`,
    (n) => plural(n, "διόρθωση τιμής ΦΠΑ", "διορθώσεις τιμών ΦΠΑ"),
    "info",
  );
  for (const r of db
    .prepare(`SELECT id, model, old_price, new_price, vat_pct, status, COALESCE(undone_at, applied_at, created_at) AS at FROM price_changes WHERE status IN ('applied','undone','error') ORDER BY id DESC LIMIT ?`)
    .all(limit) as { id: number; model: string; old_price: number; new_price: number; vat_pct: number; status: string; at: string }[]) {
    const g = (n: number) => (n * (1 + r.vat_pct / 100)).toFixed(2).replace(".", ",");
    const verb = r.status === "undone" ? "αναιρέθηκε" : r.status === "error" ? "απέτυχε" : "";
    out.push({ key: `p${r.id}`, text: `Τιμή ${r.model}: ${g(r.old_price)} → ${g(r.new_price)} €${verb ? ` (${verb})` : ""}`, at: r.at, tone: r.status === "error" ? "error" : "warn" });
  }
  for (const r of db
    .prepare(`SELECT id, name, status, COALESCE(undone_at, created_at) AS at FROM manufacturer_logo_changes ORDER BY id DESC LIMIT ?`)
    .all(limit) as { id: number; name: string; status: string; at: string }[])
    out.push({ key: `l${r.id}`, text: `Λογότυπο «${r.name}» ${r.status === "undone" ? "αναιρέθηκε" : r.status === "failed" ? "απέτυχε" : "ορίστηκε"}`, at: r.at, tone: r.status === "failed" ? "error" : "info" });
  for (const r of db.prepare(`SELECT s.id, s.file_name, s.created_at, (SELECT COUNT(*) FROM scan_items i WHERE i.scan_id = s.id) n FROM scans s ORDER BY s.created_at DESC LIMIT ?`).all(limit) as {
    id: string;
    file_name: string;
    created_at: string;
    n: number;
  }[])
    out.push({ key: `c${r.id}`, text: `Κατάλογος ${r.file_name}: ${r.n} γραμμές`, at: r.created_at, tone: "info" });
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}
