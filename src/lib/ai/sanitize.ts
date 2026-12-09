import "server-only";
import * as cheerio from "cheerio";

/**
 * Whitelist HTML sanitizer for product descriptions (AI output and user edits) before
 * anything is sent to OpenCart. Keeps simple formatting only; removes every attribute,
 * scripts, styles, links, images and iframes.
 */
const ALLOWED = new Set(["p", "br", "ul", "ol", "li", "strong", "b", "em", "i", "h3", "h4", "table", "thead", "tbody", "tr", "th", "td"]);
const DROP_WITH_CONTENT = new Set(["script", "style", "iframe", "object", "embed", "noscript", "template", "svg", "math", "form", "input", "button", "select", "textarea"]);

export function sanitizeDescription(html: string): string {
  const $ = cheerio.load(`<div id="__root">${html}</div>`, null, false);
  const root = $("#__root");
  // NB: htmlparser2 gives <script>/<style> their own node types ("script"/"style"), not "tag".
  const isElement = (el: { type: string }) => el.type === "tag" || el.type === "script" || el.type === "style";
  root.find("*").each((_, el) => {
    if (!isElement(el)) return;
    const tag = el.tagName.toLowerCase();
    const node = $(el);
    if (DROP_WITH_CONTENT.has(tag)) {
      node.remove();
      return;
    }
    for (const name of Object.keys(el.attribs ?? {})) node.removeAttr(name);
  });
  // unwrap disallowed (keep their text), deepest first
  root
    .find("*")
    .toArray()
    .reverse()
    .forEach((el) => {
      if (isElement(el) && !ALLOWED.has(el.tagName.toLowerCase())) $(el).replaceWith($(el).contents());
    });
  root.find("*").addBack().contents().each((_, n) => {
    if (n.type === "comment" || n.type === "directive" || n.type === "cdata") $(n).remove();
  });
  return (root.html() ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

/** Plain text → HTML paragraphs (for manual descriptions written without markup). */
export function textToHtml(text: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}
