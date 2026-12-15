import "server-only";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import * as cheerio from "cheerio";
import { getDataDir } from "@/lib/env";
import type { AnyNode } from "domhandler";
import { safeFetch } from "@/lib/net/safe-fetch";
import { formatPriceRaw } from "@/lib/pricing";
import type { SupplierPrice } from "@/lib/work/types";
import { hasCredentials, isLoggedIn, isLoginUrl, loginSupplier, supplierJar } from "./session";
import type { SupplierProfile } from "./schema";
import { buildSearchUrl } from "./transform";

/**
 * Generic supplier-site adapter (Phase 3).
 * Works on most e-shops automatically (OpenCart, WooCommerce, Shopify, Magento, PrestaShop and
 * any site with JSON-LD / Open Graph markup). Per-supplier CSS selectors in the profile
 * (profile.scrape.*) override the automatic detection when needed.
 * READ-ONLY: it only performs GET requests through safeFetch (SSRF-guarded) — plus, when the site
 * requires it, the customer-login POST of ./session.ts (credentials from .env.local only).
 */

export type Candidate = { url: string; title: string; image: string | null; score: number };
/** why a search came back empty: what page we actually received (saved locally for inspection) */
export type SearchDiagnostic = { pageTitle: string; finalUrl: string; bytes: number; links: number; productCards: number; savedTo: string | null };
export type SearchResult = {
  query: string;
  searchUrl: string;
  finalUrl: string;
  candidates: Candidate[];
  directProduct: boolean;
  diagnostic?: SearchDiagnostic;
};
export type ProductPage = { url: string; title: string; description: string; images: string[]; price: SupplierPrice | null };

const KNOWN_RESULT_SELECTORS = [
  ".product-thumb .caption a", // OpenCart 2/3
  ".product-thumb .name a",
  ".product-layout .name a",
  "a.woocommerce-LoopProduct-link", // WooCommerce
  "li.product a.woocommerce-loop-product__link",
  "a.product-item-link", // Magento
  ".product-miniature .product-title a", // PrestaShop
  "a[href*='/products/']", // Shopify
  ".product-name a",
  ".product-title a",
];

function decode(body: Buffer, contentType: string): string {
  let charset = /charset=([\w-]+)/i.exec(contentType)?.[1];
  if (!charset) {
    const head = body.subarray(0, 4096).toString("latin1");
    charset = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  }
  try {
    return new TextDecoder(charset?.toLowerCase() || "utf-8").decode(body);
  } catch {
    return body.toString("utf8");
  }
}

async function load(url: string, profile: SupplierProfile, referer?: string) {
  const get = () => safeFetch(url, { maxBytes: 6 * 1024 * 1024, referer, jar: supplierJar(profile) });
  let res = await get();
  if (isLoginUrl(res.url) && !isLoginUrl(url)) {
    // the site wants a logged-in customer: log in (credentials from .env.local) and retry once
    await loginSupplier(profile);
    res = await get();
    if (isLoginUrl(res.url)) throw new Error("Συνδέθηκα στο site του προμηθευτή αλλά η σελίδα ζητά ξανά σύνδεση.");
  }
  if (!/html|xml/i.test(res.contentType) && res.contentType !== "") {
    throw new Error(`Η σελίδα δεν είναι HTML (${res.contentType}).`);
  }
  const html = decode(res.body, res.contentType);
  return { $: cheerio.load(html), finalUrl: res.url, html };
}

function abs(href: string | undefined | null, base: string): string | null {
  if (!href) return null;
  const h = href.trim();
  if (!h || h.startsWith("data:") || h.startsWith("javascript:") || h.startsWith("#") || h.startsWith("mailto:")) return null;
  try {
    const u = new URL(h, base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

function imgSrc($: cheerio.CheerioAPI, el: cheerio.Cheerio<AnyNode>, base: string): string | null {
  for (const attr of ["data-zoom-image", "data-large_image", "data-large-image", "data-src", "data-lazy", "data-original", "src"]) {
    const v = el.attr(attr);
    const u = abs(v, base);
    if (u) return u;
  }
  const srcset = el.attr("srcset") ?? el.attr("data-srcset");
  if (srcset) {
    const best = srcset
      .split(",")
      .map((p) => p.trim().split(/\s+/))
      .map(([u, w]) => ({ u, w: parseInt(w ?? "0", 10) || 0 }))
      .sort((a, b) => b.w - a.w)[0];
    return abs(best?.u, base);
  }
  return null;
}

function jsonLdProducts($: cheerio.CheerioAPI): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const visit = (n: unknown) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(visit);
    const o = n as Record<string, unknown>;
    const t = o["@type"];
    if (t === "Product" || (Array.isArray(t) && t.includes("Product"))) out.push(o);
    if (o["@graph"]) visit(o["@graph"]);
  };
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      visit(JSON.parse($(el).text()));
    } catch {}
  });
  return out;
}

function looksLikeProductPage($: cheerio.CheerioAPI): boolean {
  return (
    jsonLdProducts($).length > 0 ||
    /product/i.test($('meta[property="og:type"]').attr("content") ?? "") ||
    $("#product, #button-cart, form.cart, .product-info-main, [itemtype*='schema.org/Product']").length > 0
  );
}

/** query-string keys that only carry the search/listing state, never identify a product */
const SEARCH_PARAMS = ["search", "q", "s", "query", "keyword", "keywords", "tag", "description", "sub_category", "category_id", "sort", "order", "limit", "page", "post_type"];

function norm(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9α-ω]/gi, "");
}

export async function searchSupplier(profile: SupplierProfile, query: string, fullCode?: string): Promise<SearchResult> {
  if (!profile.searchUrlTemplate) throw new Error("Ο προμηθευτής δεν έχει URL αναζήτησης (ρυθμίσεις προμηθευτή).");
  const searchUrl = buildSearchUrl(profile.searchUrlTemplate, query);
  if (!searchUrl) throw new Error("Το URL αναζήτησης του προμηθευτή δεν περιέχει {query}.");
  const { $, finalUrl, html } = await load(searchUrl, profile);
  const r = parseSearch($, searchUrl, finalUrl, query, profile, fullCode);
  if (r.candidates.length === 0) {
    // keep a local copy of what the supplier's site actually returned, to see why nothing matched
    let savedTo: string | null = null;
    try {
      const dir = path.resolve(/*turbopackIgnore: true*/ process.cwd(), getDataDir(), "debug");
      await mkdir(dir, { recursive: true });
      savedTo = path.join(dir, `search-${profile.id}.html`);
      await writeFile(savedTo, `<!-- ${searchUrl} -> ${finalUrl} -->\n${html}`);
    } catch {
      savedTo = null;
    }
    r.diagnostic = {
      pageTitle: clean($("title").first().text()).slice(0, 150),
      finalUrl,
      bytes: html.length,
      links: $("a[href]").length,
      productCards: $(".product-thumb, .product-layout, li.product, .product-item, .product-miniature").length,
      savedTo,
    };
  }
  return r;
}

/** Exported for tests: parses an already-loaded search results page. */
export function parseSearchHtml(
  html: string,
  searchUrl: string,
  finalUrl: string,
  query: string,
  profile: SupplierProfile,
  fullCode?: string,
): SearchResult {
  return parseSearch(cheerio.load(html), searchUrl, finalUrl, query, profile, fullCode);
}

function parseSearch(
  $: cheerio.CheerioAPI,
  searchUrl: string,
  finalUrl: string,
  query: string,
  profile: SupplierProfile,
  fullCode?: string,
): SearchResult {
  const searchHost = new URL(finalUrl).hostname.replace(/^www\./, "");

  // Some shops redirect straight to the product when there is exactly one hit.
  const redirectedAway = new URL(finalUrl).pathname !== new URL(searchUrl).pathname;
  if (redirectedAway && looksLikeProductPage($)) {
    const p = parseProduct($, finalUrl, profile);
    return {
      query,
      searchUrl,
      finalUrl,
      directProduct: true,
      candidates: [{ url: finalUrl, title: p.title, image: p.images[0] ?? null, score: 10 }],
    };
  }

  let anchors: cheerio.Cheerio<AnyNode> | null = null;
  if (profile.scrape.resultLink) {
    anchors = $(profile.scrape.resultLink);
  } else {
    for (const sel of KNOWN_RESULT_SELECTORS) {
      const found = $(sel).filter((_, el) => !!$(el).attr("href"));
      if (found.length > 0) {
        anchors = found;
        break;
      }
    }
  }
  const generic = !anchors || anchors.length === 0;
  if (generic) anchors = $("a[href]");

  const q = norm(query);
  // The exact catalogue code (or the code without its numeric prefix, 501-TTG02 → TTG02) ranks first.
  const exact = [fullCode, fullCode?.replace(/^\d+-/, "")].filter((c): c is string => !!c && norm(c).length >= 3).map(norm);
  const map = new Map<string, Candidate>();
  anchors!.each((_, el) => {
    const a = $(el).is("a") ? $(el) : $(el).find("a[href]").first();
    const raw = abs(a.attr("href"), finalUrl);
    if (!raw) return;
    const u = new URL(raw);
    if (u.hostname.replace(/^www\./, "") !== searchHost) return;
    // OpenCart (and others) append the search terms to every result link ("…&product_id=12&search=432-52-617"):
    // drop them, so links are not mistaken for the search page and do not all "contain" the code
    for (const k of SEARCH_PARAMS) u.searchParams.delete(k);
    const url = u.toString();
    const route = u.searchParams.get("route") ?? "";
    if (/(cart|checkout|account|login|wishlist|compare|search|contact)/i.test(u.pathname + " " + route)) return;
    if (/^(common|information)\//i.test(route)) return;
    // container = nearest ancestor that also holds an image (product card)
    let card = a;
    for (let i = 0; i < 4 && card.find("img").length === 0 && card.parent().length; i++) card = card.parent();
    const img = card.find("img").first();
    const image = img.length ? imgSrc($, img, finalUrl) : null;
    const title = clean(a.text()) || clean(a.attr("title") ?? "") || clean(img.attr("alt") ?? "");
    if (!title && !image) return;

    let score = 0;
    const nt = norm(title);
    if (q && nt.includes(q)) score += 4;
    if (q && norm(u.pathname + u.search).includes(q)) score += 2;
    if (exact.some((e) => nt.includes(e) || norm(u.pathname + u.search).includes(e))) score += 6;
    if (image) score += 1;
    if (!generic) score += 2;
    if (generic && score < 3) return; // generic mode: only links that clearly relate to the query

    const prev = map.get(url);
    if (!prev) map.set(url, { url, title: title.slice(0, 200), image, score });
    else {
      if (!prev.title && title) prev.title = title.slice(0, 200);
      if (!prev.image && image) prev.image = image;
      prev.score = Math.max(prev.score, score);
    }
  });

  const candidates = [...map.values()].sort((a, b) => b.score - a.score).slice(0, 30);
  return { query, searchUrl, finalUrl, candidates, directProduct: false };
}

function htmlToText($: cheerio.CheerioAPI, el: cheerio.Cheerio<AnyNode>): string {
  const c = el.clone();
  c.find("script, style, noscript, iframe, form, button").remove();
  c.find("br").replaceWith("\n");
  c.find("p, div, li, tr, h1, h2, h3, h4, h5, h6, ul, ol, table").each((_, n) => {
    $(n).append("\n");
  });
  c.find("li").each((_, n) => {
    $(n).prepend("• ");
  });
  return c
    .text()
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").trim())
    .filter((l, i, arr) => l !== "" || (i > 0 && arr[i - 1] !== ""))
    .join("\n")
    .trim()
    .slice(0, 8000);
}

function parseProduct($: cheerio.CheerioAPI, url: string, profile: SupplierProfile): ProductPage {
  const ld = jsonLdProducts($)[0];
  const sel = profile.scrape;

  let title = sel.productTitle ? clean($(sel.productTitle).first().text()) : "";
  if (!title && typeof ld?.name === "string") title = clean(ld.name);
  if (!title) title = clean($('meta[property="og:title"]').attr("content") ?? "");
  if (!title) title = clean($("h1").first().text());
  if (!title) title = clean($("title").text());

  let description = sel.productDescription ? htmlToText($, $(sel.productDescription).first()) : "";
  if (!description) {
    for (const s of [
      "#tab-description",
      ".woocommerce-Tabs-panel--description",
      "#description",
      ".product-description",
      ".product.attribute.description",
      "[itemprop=description]",
      ".product-single__description",
    ]) {
      const el = $(s).first();
      if (el.length) {
        description = htmlToText($, el);
        if (description) break;
      }
    }
  }
  if (!description && typeof ld?.description === "string") description = clean(cheerio.load(ld.description).text());
  if (!description) description = clean($('meta[property="og:description"]').attr("content") ?? $('meta[name="description"]').attr("content") ?? "");

  const imgs: string[] = [];
  const push = (u: string | null) => {
    if (!u) return;
    if (/\.svg(\?|$)/i.test(u) || /(logo|icon|placeholder|sprite|loader|banner|payment)/i.test(u)) return;
    // skip small thumbnails such as OpenCart's image/cache/...-74x74.jpg
    const dims = /-(\d{2,4})x(\d{2,4})\.(jpe?g|png|webp|gif)(\?|$)/i.exec(u);
    if (dims && Number(dims[1]) < 300 && Number(dims[2]) < 300) return;
    if (!imgs.includes(u)) imgs.push(u);
  };
  if (sel.productImages) {
    $(sel.productImages).each((_, el) => {
      const e = $(el);
      push(e.is("a") ? abs(e.attr("href"), url) : imgSrc($, e, url));
    });
  } else {
    const ldImg = ld?.image;
    const list = Array.isArray(ldImg) ? ldImg : ldImg ? [ldImg] : [];
    for (const i of list) push(abs(typeof i === "string" ? i : ((i as { url?: string })?.url ?? null), url));
    $("a[data-zoom-image], [data-large_image], .thumbnails a, .woocommerce-product-gallery__image a, a.thumbnail, .product-gallery a, a[data-fancybox], a[rel^='prettyPhoto'], a.lightbox").each(
      (_, el) => {
        const e = $(el);
        const href = e.attr("data-large_image") ?? e.attr("data-zoom-image") ?? e.attr("href");
        if (href && /\.(jpe?g|png|webp|gif)(\?|$)/i.test(href)) push(abs(href, url));
      },
    );
    $("img[itemprop=image], .product-gallery img, .woocommerce-product-gallery img, .thumbnails img, #product img").each((_, el) => {
      push(imgSrc($, $(el), url));
    });
    push(abs($('meta[property="og:image"]').attr("content"), url));
  }

  return { url, title: title.slice(0, 300), description, images: imgs.slice(0, 20), price: extractPrice($, ld, sel.productPrice ?? "") };
}

const AMOUNT = /\d{1,3}(?:[.\s]\d{3})*(?:[.,]\d{2})|\d+(?:[.,]\d{1,2})?/;
const EX_TAX = /(?:Χωρίς\s*Φ\.?\s*Π\.?\s*Α\.?|χωρις\s*φπα|Ex\s*Tax|Excl\.?\s*(?:VAT|Tax)|Καθαρή\s+τιμή)\s*:?\s*€?\s*([\d.,\s]+)/i;

/** First amount in a text as "18,20" (null if none). */
function amountOf(t: string | undefined | null): string | null {
  const m = (t ?? "").replace(/\u00a0/g, " ").match(AMOUNT);
  return m ? formatPriceRaw(m[0]) : null;
}

/**
 * The product price as the page shows it (OpenCart/WooCommerce/JSON-LD), plus the "χωρίς ΦΠΑ"
 * line when there is one. Many B2B shops show prices only to logged-in customers.
 */
function extractPrice($: cheerio.CheerioAPI, ld: Record<string, unknown> | undefined, selector: string): SupplierPrice | null {
  const loggedIn = $("a[href*='account/logout']").length > 0;
  const scope = $("#content, #product, .product-info, main").first();
  const area = scope.length ? scope : $("body");
  let raw: string | null = null;
  if (selector) raw = amountOf($(selector).first().text());
  for (const s of [".price-new", "#product .price", ".product-info .price", "ul.list-unstyled h2", "[itemprop=price]", ".product-price", "p.price .amount", ".price"]) {
    if (raw) break;
    const el = area.find(s).first();
    raw = amountOf(el.attr("content") ?? el.text());
  }
  if (!raw) {
    const offers = ld?.offers as Record<string, unknown> | Record<string, unknown>[] | undefined;
    const o = Array.isArray(offers) ? offers[0] : offers;
    raw = amountOf(o?.price != null ? String(o.price) : null);
  }
  const ex = area.text().replace(/\s+/g, " ").match(EX_TAX);
  const exTax = ex ? amountOf(ex[1]) : null;
  if (!raw && !exTax) return loggedIn ? { raw: null, exTax: null, loggedIn, loginError: null } : null;
  return { raw, exTax, loggedIn, loginError: null };
}

/** Exported for tests. */
export function parseProductHtml(html: string, url: string, profile: SupplierProfile): ProductPage {
  return parseProduct(cheerio.load(html), url, profile);
}

/**
 * Unattended pick from a code search («Φόρτωση από προμηθευτή» for a whole catalogue): the one product
 * whose title, link or image file carries the catalogue code — or the only product result at all.
 * Brand/category links that shops list next to products («MTX») are not products. Anything else
 * (several matches, none) is left for the user to choose.
 */
export function autoPick(candidates: Candidate[], code: string): { url: string; exact: boolean } | null {
  const isProduct = (c: Candidate) => {
    const u = new URL(c.url);
    const route = u.searchParams.get("route") ?? "";
    return !/manufacturer|category|brand/i.test(route + " " + u.pathname);
  };
  const products = candidates.filter(isProduct);
  const keys = [code, code.replace(/^\d+-/, "")].map(norm).filter((k) => k.length >= 3);
  const has = (c: Candidate) => {
    const hay = [c.title, decodeURIComponent(c.url), c.image ? decodeURIComponent(c.image) : ""].map(norm);
    return keys.some((k) => hay.some((h) => h.includes(k)));
  };
  const exact = products.filter(has);
  if (exact.length === 1) return { url: exact[0].url, exact: true };
  if (exact.length === 0 && products.length === 1) return { url: products[0].url, exact: false };
  return null;
}

export async function fetchProductPage(profile: SupplierProfile, url: string): Promise<ProductPage> {
  // B2B shops hide prices from guests: log in first when credentials are configured.
  let loginError: string | null = null;
  if (hasCredentials(profile) && !isLoggedIn(profile)) {
    try {
      await loginSupplier(profile);
    } catch (e) {
      loginError = e instanceof Error ? e.message : "Η σύνδεση απέτυχε.";
    }
  }
  const { $, finalUrl } = await load(url, profile);
  const page = parseProduct($, finalUrl, profile);
  if (loginError) page.price = { raw: page.price?.raw ?? null, exTax: page.price?.exTax ?? null, loggedIn: false, loginError };
  return page;
}
