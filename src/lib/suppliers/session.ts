import "server-only";
import * as cheerio from "cheerio";
import { CookieJar, safeFetch } from "@/lib/net/safe-fetch";
import type { SupplierProfile } from "./schema";

/**
 * Login to a supplier's B2B shop (customer account) so search pages and images that need a
 * logged-in customer can be read.
 *
 *  - credentials come ONLY from server env (.env.local, edited by the user):
 *      CARTFLOW_SUPPLIER_<ID>_USER / CARTFLOW_SUPPLIER_<ID>_PASS   (ID = supplier slug, upper-case, - → _)
 *    they are never stored in the DB, never logged and never sent to the browser
 *  - the session cookies live in server memory only, in a jar bound to the supplier's site,
 *    so they are never sent to any other host
 *  - the login form is OpenCart's standard one (index.php?route=account/login, fields email/password)
 *  - still read-only on the supplier side: the only POST is the login form itself
 */

export function credentialEnvNames(profile: Pick<SupplierProfile, "id">) {
  const key = profile.id.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  return { user: `CARTFLOW_SUPPLIER_${key}_USER`, pass: `CARTFLOW_SUPPLIER_${key}_PASS` };
}

function credentials(profile: Pick<SupplierProfile, "id">) {
  const n = credentialEnvNames(profile);
  const user = process.env[n.user]?.trim() ?? "";
  const pass = process.env[n.pass] ?? "";
  return user && pass ? { user, pass } : null;
}

/** For the UI: only whether a login is configured — never the values. */
export function hasCredentials(profile: Pick<SupplierProfile, "id">): boolean {
  return credentials(profile) !== null;
}

function siteOrigin(profile: SupplierProfile): string | null {
  try {
    return new URL(profile.searchUrlTemplate.replace("{query}", "x")).origin;
  } catch {
    return null;
  }
}

/** true when the URL is the shop's customer-login page (where guests get redirected) */
export function isLoginUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.searchParams.get("route") === "account/login" || /\/(account\/)?login\/?$/i.test(u.pathname);
  } catch {
    return false;
  }
}

type Session = { jar: CookieJar; loggedIn: boolean; pending: Promise<void> | null };
const g = globalThis as unknown as { __cartflowSupplierSessions?: Map<string, Session> };
const sessions = (g.__cartflowSupplierSessions ??= new Map());

/** The supplier's cookie jar, or undefined when no login is configured (plain guest requests). */
export function supplierJar(profile: SupplierProfile): CookieJar | undefined {
  if (!credentials(profile)) return undefined;
  const origin = siteOrigin(profile);
  if (!origin) return undefined;
  let s = sessions.get(profile.id);
  if (!s || !s.jar.matches(new URL(origin))) {
    s = { jar: new CookieJar(origin), loggedIn: false, pending: null };
    sessions.set(profile.id, s);
  }
  return s.jar;
}

export class SupplierLoginError extends Error {}

/** True once a login of this server process succeeded (cleared again when the site asks to log in). */
export function isLoggedIn(profile: Pick<SupplierProfile, "id">): boolean {
  return sessions.get(profile.id)?.loggedIn === true;
}

/** Logs in (once at a time per supplier). Throws SupplierLoginError with a Greek message. */
export async function loginSupplier(profile: SupplierProfile): Promise<void> {
  const cred = credentials(profile);
  const n = credentialEnvNames(profile);
  if (!cred)
    throw new SupplierLoginError(
      `Το site του προμηθευτή ζητά σύνδεση πελάτη. Πρόσθεσε στο .env.local τα ${n.user} και ${n.pass} και κάνε επανεκκίνηση του npm run dev.`,
    );
  const origin = siteOrigin(profile);
  if (!origin) throw new SupplierLoginError("Δεν βρέθηκε η διεύθυνση του site (URL αναζήτησης).");
  const jar = supplierJar(profile)!;
  const s = sessions.get(profile.id)!;
  if (s.pending) return s.pending;
  s.pending = (async () => {
    jar.clear();
    s.loggedIn = false;
    const loginUrl = `${origin}/index.php?route=account/login`;
    // 1) GET the form first: session cookie (OCSESSID) + any hidden fields of the form
    const page = await safeFetch(loginUrl, { jar, maxBytes: 3 * 1024 * 1024, timeoutMs: 20000 });
    const $ = cheerio.load(page.body.toString("utf8"));
    const form = $("form").filter((_, f) => $(f).find('input[name="password"]').length > 0).first();
    const fields: Record<string, string> = {};
    form.find("input[type=hidden][name]").each((_, el) => {
      fields[$(el).attr("name")!] = $(el).attr("value") ?? "";
    });
    let action = loginUrl;
    try {
      const a = form.attr("action");
      if (a) action = new URL(a, page.url).toString();
    } catch {
      /* keep default */
    }
    if (!jar.matches(new URL(action)))
      throw new SupplierLoginError("Η φόρμα σύνδεσης στέλνει σε άλλο site — ακυρώθηκε.");
    // 2) POST email/password; OpenCart answers with a redirect to account/account on success
    const res = await safeFetch(action, {
      jar,
      form: { ...fields, email: cred.user, password: cred.pass },
      referer: page.url,
      maxBytes: 3 * 1024 * 1024,
      timeoutMs: 20000,
    });
    if (isLoginUrl(res.url)) {
      const $r = cheerio.load(res.body.toString("utf8"));
      const msg = $r(".alert-danger, .alert.alert-danger, .text-danger").first().text().replace(/\s+/g, " ").trim();
      throw new SupplierLoginError(
        `Η σύνδεση στο site του προμηθευτή απέτυχε${msg ? `: «${msg.slice(0, 200)}»` : ""}. Έλεγξε τα ${n.user}/${n.pass} στο .env.local.`,
      );
    }
    s.loggedIn = true;
  })().finally(() => {
    s.pending = null;
  });
  return s.pending;
}
