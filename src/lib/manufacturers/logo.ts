import "server-only";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import * as cheerio from "cheerio";
import sharp from "sharp";
import { AI_MODEL, aiConfigured, toAiError } from "@/lib/ai/enrich";
import { geminiReason, geminiSearchText } from "@/lib/ai/gemini";
import { anthropicConfigured, geminiConfigured, runAi } from "@/lib/ai/provider";
import { getDataDir } from "@/lib/env";
import { safeFetch } from "@/lib/net/safe-fetch";

/**
 * Manufacturer logo finder.
 *   1. official site: given by the user, or found by Claude with web search (ANTHROPIC_API_KEY, server-side)
 *   2. logo candidates from that site's HTML (JSON-LD logo, <img> with "logo", icons, og:image) — GET only, via safeFetch
 *   3. each candidate → PNG (max 800×400, transparency kept), stored locally until the user picks one
 * Nothing is sent to the shop here; the user always chooses.
 */

export type LogoCandidate = { id: string; dataUrl: string; width: number; height: number; source: string; kind: string };
export type BrandSite = { url: string; why: string };

const MAX_W = 800;
const MAX_H = 400;
const ID_RE = /^[0-9a-f-]{36}$/;

function candDir() {
  return path.resolve(/*turbopackIgnore: true*/ process.cwd(), getDataDir(), "logos", "candidates");
}

async function cleanupOld() {
  try {
    const dir = candDir();
    const now = Date.now();
    for (const f of await readdir(dir)) {
      const p = path.join(dir, f);
      if (now - (await stat(p)).mtimeMs > 24 * 3600_000) await unlink(p).catch(() => {});
    }
  } catch {
    /* folder not there yet */
  }
}

/** Any image (PNG/JPEG/WebP/GIF/SVG…) → PNG logo, or null when unusable (too small, not an image). */
export async function toLogoPng(buf: Buffer): Promise<{ png: Buffer; width: number; height: number } | null> {
  try {
    const img = sharp(buf, { density: 300, limitInputPixels: 40_000_000, animated: false });
    const meta = await img.metadata();
    if (!meta.width || !meta.height) return null;
    const isSvg = meta.format === "svg";
    if (!isSvg && Math.max(meta.width, meta.height) < 48) return null; // favicons
    const out = await img
      .rotate()
      .ensureAlpha()
      .trim({ threshold: 4 })
      .resize(MAX_W, MAX_H, { fit: "inside", withoutEnlargement: !isSvg })
      .png({ compressionLevel: 9 })
      .toBuffer({ resolveWithObject: true });
    if (out.info.width < 16 || out.info.height < 16) return null;
    return { png: out.data, width: out.info.width, height: out.info.height };
  } catch {
    return null;
  }
}

export async function storeCandidate(png: Buffer, width: number, height: number, source: string, kind: string): Promise<LogoCandidate> {
  const id = randomUUID();
  await mkdir(candDir(), { recursive: true });
  await writeFile(path.join(candDir(), `${id}.png`), png);
  return { id, dataUrl: `data:image/png;base64,${png.toString("base64")}`, width, height, source, kind };
}

export async function readCandidate(id: string): Promise<Buffer> {
  if (!ID_RE.test(id)) throw new Error("Μη έγκυρο λογότυπο.");
  try {
    return await readFile(path.join(candDir(), `${id}.png`));
  } catch {
    throw new Error("Το λογότυπο που διάλεξες έληξε — κάνε ξανά αναζήτηση.");
  }
}

// ------------------------------------------------------------------ 1. official site (Claude + web search)

export async function findBrandSites(name: string, context: string): Promise<BrandSite[]> {
  if (!aiConfigured()) throw new Error("Δεν υπάρχει ρυθμισμένο AI (ANTHROPIC_API_KEY ή Google Vertex AI) — επικόλλησε το site της μάρκας με το χέρι.");
  const prompt = `Find the OFFICIAL website of the manufacturer / brand «${name}».
Context — a product of this brand sold by a Greek motorcycle parts shop: «${context.slice(0, 300)}».
The brand name may be ambiguous (other companies can share it): pick the company that matches the context.
Prefer the brand's own site; never marketplaces (eBay, Amazon, AliExpress), shops or distributors unless no official site exists.
Answer with ONLY a JSON object, no other text: {"sites":[{"url":"https://...","why":"one short Greek sentence"}]} — best first, at most 3, empty list if unsure.`;

  // Gemini with Google Search grounding; on failure (and with an Anthropic key) Claude below
  let text: string | null = null;
  if (geminiConfigured()) {
    try {
      text = (await geminiSearchText({ kind: "logo", prompt, maxOutput: 4000 })).text;
    } catch (e) {
      if (!anthropicConfigured()) throw new Error(`Google Gemini: ${geminiReason(e)}.`);
    }
  }
  if (text == null) text = await claudeBrandSearch(prompt);
  return parseSites(text);
}

async function claudeBrandSearch(prompt: string): Promise<string> {
  let msg: Anthropic.Message | null = null;
  try {
    ({ msg } = await runAi("logo", null, 120_000, async ({ client, provider, spend }) => {
      // Vertex AI has only the basic web search tool (no dynamic filtering)
      const tools: Anthropic.Messages.ToolUnion[] = [
        provider === "vertex"
          ? { type: "web_search_20250305", name: "web_search", max_uses: 4 }
          : { type: "web_search_20260209", name: "web_search", max_uses: 4 },
      ];
      const messages: Anthropic.MessageParam[] = [{ role: "user", content: prompt }];
      let m: Anthropic.Message | null = null;
      for (let i = 0; i < 4; i++) {
        m = await client.messages.create({ model: AI_MODEL, max_tokens: 4000, tools, messages });
        spend(m);
        if (m.stop_reason !== "pause_turn") break;
        // server-side search loop paused: send the turn back unchanged, the server resumes it
        messages.splice(1, messages.length - 1, { role: "assistant", content: m.content });
      }
      return m!;
    }));
  } catch (e) {
    const err = toAiError(e);
    throw err instanceof Error ? err : new Error(String(err));
  }
  if (!msg) return "";
  if (msg.stop_reason === "refusal") throw new Error("Το μοντέλο αρνήθηκε την αναζήτηση.");
  return msg.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

function parseSites(text: string): BrandSite[] {
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as { sites?: { url?: unknown; why?: unknown }[] };
    return (parsed.sites ?? [])
      .map((s) => ({ url: String(s.url ?? ""), why: String(s.why ?? "") }))
      .filter((s) => /^https?:\/\//.test(s.url))
      .slice(0, 3);
  } catch {
    return [];
  }
}

// ------------------------------------------------------------------ 2. candidates from the site

function srcsetBest(srcset: string | undefined): string | undefined {
  if (!srcset) return undefined;
  const parts = srcset.split(",").map((p) => p.trim().split(/\s+/));
  parts.sort((a, b) => parseFloat(b[1] ?? "1") - parseFloat(a[1] ?? "1"));
  return parts[0]?.[0];
}

export function logoUrlsFromHtml(html: string, baseUrl: string): { url: string; kind: string }[] {
  const $ = cheerio.load(html);
  const out: { url: string; kind: string; score: number }[] = [];
  const add = (raw: string | undefined, kind: string, score: number) => {
    if (!raw || raw.startsWith("data:")) return;
    try {
      const u = new URL(raw.trim(), baseUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") return;
      out.push({ url: u.toString(), kind, score });
    } catch {
      /* ignore */
    }
  };

  // JSON-LD Organization / Brand logo
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const walk = (n: unknown): void => {
        if (Array.isArray(n)) return n.forEach(walk);
        if (!n || typeof n !== "object") return;
        const o = n as Record<string, unknown>;
        const logo = o.logo;
        if (typeof logo === "string") add(logo, "δηλωμένο λογότυπο (JSON-LD)", 100);
        else if (logo && typeof logo === "object") add(String((logo as Record<string, unknown>).url ?? ""), "δηλωμένο λογότυπο (JSON-LD)", 100);
        if (o["@graph"]) walk(o["@graph"]);
      };
      walk(JSON.parse($(el).text()));
    } catch {
      /* bad JSON-LD */
    }
  });

  // <img> that look like the logo; header/nav ones first
  $("img").each((_, el) => {
    const $el = $(el);
    const attrs = [$el.attr("class"), $el.attr("id"), $el.attr("alt"), $el.attr("src"), $el.parent().attr("class"), $el.parent().attr("id")]
      .join(" ")
      .toLowerCase();
    if (!/logo|brand/.test(attrs)) return;
    const inHeader = $el.closest("header, nav, #header, .header, [class*=header], [class*=navbar]").length > 0;
    const src = srcsetBest($el.attr("srcset")) ?? $el.attr("data-src") ?? $el.attr("src");
    add(src, inHeader ? "λογότυπο κεφαλίδας" : "εικόνα «logo»", inHeader ? 90 : 70);
  });
  // logo <svg><image href> / <use> are rare; <object>/<embed> of an svg logo
  $('object[data*="logo"], embed[src*="logo"]').each((_, el) => add($(el).attr("data") ?? $(el).attr("src"), "λογότυπο (svg)", 80));

  // icons, then the share image
  $('link[rel~="apple-touch-icon"], link[rel~="icon"]').each((_, el) => {
    const sizes = parseInt(($(el).attr("sizes") ?? "0").split("x")[0], 10) || 0;
    add($(el).attr("href"), "εικονίδιο site", 30 + Math.min(sizes, 512) / 20);
  });
  add($('meta[property="og:image"]').attr("content"), "εικόνα κοινοποίησης", 20);

  const seen = new Set<string>();
  return out
    .sort((a, b) => b.score - a.score)
    .filter((c) => (seen.has(c.url) ? false : (seen.add(c.url), true)))
    .slice(0, 8)
    .map(({ url, kind }) => ({ url, kind }));
}

export async function logoCandidatesFromSite(siteUrl: string): Promise<{ finalUrl: string; candidates: LogoCandidate[] }> {
  await cleanupOld();
  const page = await safeFetch(siteUrl, { maxBytes: 4 * 1024 * 1024, timeoutMs: 20_000 });
  const html = page.body.toString("utf8");
  const urls = logoUrlsFromHtml(html, page.url);
  const candidates: LogoCandidate[] = [];
  const results = await Promise.allSettled(
    urls.map(async (c) => {
      const res = await safeFetch(c.url, { maxBytes: 3 * 1024 * 1024, timeoutMs: 15_000, accept: "image/*,*/*;q=0.5", referer: page.url });
      const logo = await toLogoPng(res.body);
      return logo ? { ...logo, source: c.url, kind: c.kind } : null;
    }),
  );
  const seenSize = new Set<string>();
  for (const r of results) {
    if (r.status !== "fulfilled" || !r.value) continue;
    const key = `${r.value.width}x${r.value.height}:${r.value.png.length}`; // same image under two URLs
    if (seenSize.has(key)) continue;
    seenSize.add(key);
    candidates.push(await storeCandidate(r.value.png, r.value.width, r.value.height, r.value.source, r.value.kind));
  }
  return { finalUrl: page.url, candidates };
}
