import "server-only";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import zlib from "node:zlib";

/**
 * Fetch for UNTRUSTED URLs (supplier pages and the image links found in them).
 *
 *  - http/https only, default ports only (80/443)
 *  - every DNS answer is checked at CONNECT time (custom lookup), so a hostname that resolves
 *    to a private / loopback / link-local / metadata address is refused — also after redirects
 *    and against DNS-rebinding tricks
 *  - redirects followed manually (max 5), each hop re-validated
 *  - hard limits on time and size
 *  - no cookies or credentials are sent — EXCEPT a CookieJar the caller passes explicitly (supplier
 *    login session); a jar is bound to ONE site and its cookies never go to any other host
 */

/** Session cookies for exactly one site (e.g. a supplier's B2B shop). Kept in memory only. */
export class CookieJar {
  readonly site: string;
  private cookies = new Map<string, string>();
  constructor(siteUrl: string) {
    this.site = CookieJar.siteOf(new URL(siteUrl).hostname);
  }
  static siteOf(host: string) {
    return host.toLowerCase().replace(/^www\./, "");
  }
  matches(url: URL) {
    return CookieJar.siteOf(url.hostname) === this.site;
  }
  header(url: URL): string | undefined {
    if (!this.matches(url) || this.cookies.size === 0) return undefined;
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  store(url: URL, setCookie: string[] | undefined) {
    if (!setCookie || !this.matches(url)) return;
    for (const line of setCookie) {
      const [pair, ...attrs] = line.split(";");
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired =
        value === "" || value === "deleted" || attrs.some((a) => /^\s*max-age=0\s*$/i.test(a) || /^\s*expires=.*19[67]0/i.test(a));
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  get size() {
    return this.cookies.size;
  }
  clear() {
    this.cookies.clear();
  }
}

export class SafeFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SafeFetchError";
  }
}

export type SafeResponse = { url: string; status: number; contentType: string; body: Buffer };

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

function ipv4Blocked(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local / cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 // multicast / reserved / broadcast
  );
}

export function isBlockedIp(ip: string): boolean {
  if (net.isIPv4(ip)) return ipv4Blocked(ip);
  if (!net.isIPv6(ip)) return true;
  const v = ip.toLowerCase();
  if (v === "::" || v === "::1") return true;
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return ipv4Blocked(mapped[1]);
  if (v.startsWith("::ffff:")) return true;
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v) || v.startsWith("64:ff9b:") || v.startsWith("2001:db8:");
}

const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 4);
    const list = addresses as dns.LookupAddress[];
    const bad = list.find((a) => isBlockedIp(a.address));
    if (bad || list.length === 0) {
      return callback(new SafeFetchError(`Μη επιτρεπτή διεύθυνση (${hostname} → ${bad?.address ?? "καμία"}).`), "", 4);
    }
    if ((options as dns.LookupOptions).all) return (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

export function assertSafeUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new SafeFetchError("Μη έγκυρο URL.");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new SafeFetchError("Επιτρέπονται μόνο http/https URL.");
  if (u.username || u.password) throw new SafeFetchError("URL με credentials δεν επιτρέπεται.");
  if (u.port && u.port !== "80" && u.port !== "443") throw new SafeFetchError("Επιτρέπονται μόνο οι θύρες 80/443.");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) && isBlockedIp(host)) throw new SafeFetchError("Μη επιτρεπτή διεύθυνση.");
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) throw new SafeFetchError("Μη επιτρεπτό hostname.");
  return u;
}

function once(
  url: URL,
  opts: { timeoutMs: number; maxBytes: number; accept: string; referer?: string },
  extra: { method: "GET" | "POST"; body?: string; cookie?: string } = { method: "GET" },
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === "https:" ? https : http;
    const req = mod.request(
      url,
      {
        method: extra.method,
        lookup: guardedLookup,
        timeout: opts.timeoutMs,
        headers: {
          "User-Agent": USER_AGENT,
          Accept: opts.accept,
          "Accept-Language": "el-GR,el;q=0.9,en;q=0.8",
          "Accept-Encoding": "gzip, deflate, br",
          ...(opts.referer ? { Referer: opts.referer } : {}),
          ...(extra.cookie ? { Cookie: extra.cookie } : {}),
          ...(extra.body != null
            ? { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": String(Buffer.byteLength(extra.body)) }
            : {}),
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          return resolve({ status, headers: res.headers, body: Buffer.alloc(0) });
        }
        const declared = Number(res.headers["content-length"] ?? 0);
        if (declared > opts.maxBytes) {
          res.destroy();
          return reject(new SafeFetchError(`Πολύ μεγάλο αρχείο (${Math.round(declared / 1024 / 1024)}MB).`));
        }
        const enc = String(res.headers["content-encoding"] ?? "").toLowerCase();
        const stream =
          enc === "gzip"
            ? res.pipe(zlib.createGunzip())
            : enc === "deflate"
              ? res.pipe(zlib.createInflate())
              : enc === "br"
                ? res.pipe(zlib.createBrotliDecompress())
                : res;
        const chunks: Buffer[] = [];
        let size = 0;
        stream.on("data", (c: Buffer) => {
          size += c.length;
          if (size > opts.maxBytes) {
            res.destroy();
            stream.destroy();
            reject(new SafeFetchError(`Ξεπεράστηκε το όριο μεγέθους (${Math.round(opts.maxBytes / 1024 / 1024)}MB).`));
            return;
          }
          chunks.push(c);
        });
        stream.on("end", () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }));
        stream.on("error", (e) => reject(e));
      },
    );
    req.on("timeout", () => req.destroy(new SafeFetchError("Λήξη χρόνου σύνδεσης.")));
    req.on("error", reject);
    if (extra.body != null) req.write(extra.body);
    req.end();
  });
}

export async function safeFetch(
  raw: string,
  opts: {
    timeoutMs?: number;
    maxBytes?: number;
    accept?: string;
    referer?: string;
    /** session cookies, sent ONLY to the jar's own site */
    jar?: CookieJar;
    /** POST these form fields (urlencoded) to the first URL; redirects are then followed with GET */
    form?: Record<string, string>;
  } = {},
): Promise<SafeResponse> {
  const o = {
    timeoutMs: opts.timeoutMs ?? 15000,
    maxBytes: opts.maxBytes ?? 5 * 1024 * 1024,
    accept: opts.accept ?? "text/html,application/xhtml+xml,*/*;q=0.8",
    referer: opts.referer,
  };
  const deadline = Date.now() + o.timeoutMs * 2;
  let url = assertSafeUrl(raw);
  for (let hop = 0; hop <= 5; hop++) {
    if (Date.now() > deadline) throw new SafeFetchError("Λήξη χρόνου.");
    let r;
    try {
      const post = hop === 0 && opts.form;
      r = await once(url, o, {
        method: post ? "POST" : "GET",
        body: post ? new URLSearchParams(opts.form).toString() : undefined,
        cookie: opts.jar?.header(url),
      });
    } catch (e) {
      if (e instanceof SafeFetchError) throw e;
      throw new SafeFetchError(`Αποτυχία λήψης από ${url.host}: ${(e as Error).message}`);
    }
    const sc = r.headers["set-cookie"];
    opts.jar?.store(url, Array.isArray(sc) ? sc : sc ? [sc] : undefined);
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.location;
      if (!loc) throw new SafeFetchError(`Redirect χωρίς Location (HTTP ${r.status}).`);
      url = assertSafeUrl(new URL(loc, url).toString());
      continue;
    }
    if (r.status < 200 || r.status >= 300) throw new SafeFetchError(`Ο server απάντησε HTTP ${r.status} (${url.host}).`);
    return { url: url.toString(), status: r.status, contentType: String(r.headers["content-type"] ?? ""), body: r.body };
  }
  throw new SafeFetchError("Πάρα πολλά redirects.");
}
