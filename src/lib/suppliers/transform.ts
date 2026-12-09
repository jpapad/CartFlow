import type { TransformStep } from "./schema";

/**
 * Applies a supplier's searchQueryTransform pipeline to a FULL catalogue code
 * and returns the query string to use on the supplier's e-shop search.
 * Pure function — runs on the server and in the browser (live preview).
 */

export type TransformTrace = { step: TransformStep; output: string; error?: string };
export type TransformResult = { input: string; output: string; trace: TransformTrace[]; error?: string };

function escapeForCharClass(chars: string): string {
  return chars.replace(/[\\\]^-]/g, "\\$&");
}

function applyStep(value: string, step: TransformStep): string {
  switch (step.type) {
    case "trim":
      return value.trim();
    case "uppercase":
      return value.toLocaleUpperCase("el-GR");
    case "lowercase":
      return value.toLocaleLowerCase("el-GR");
    case "removeChars":
      return value.replace(new RegExp(`[${escapeForCharClass(step.chars)}]`, "g"), "");
    case "takeFirst":
      return [...value].slice(0, step.n).join("");
    case "takeLast":
      return [...value].slice(-step.n).join("");
    case "stripSuffix":
      return value.replace(new RegExp(`(?:${step.pattern})$`), "");
    case "stripPrefix":
      return value.replace(new RegExp(`^(?:${step.pattern})`), "");
    case "splitTake": {
      const parts = value.split(step.separator);
      const idx = step.index < 0 ? parts.length + step.index : step.index;
      return parts[idx] ?? value;
    }
    case "regexReplace":
      return value.replace(new RegExp(step.pattern, step.flags), step.replacement);
    case "regexExtract": {
      const m = value.match(new RegExp(step.pattern));
      return m?.[step.group] ?? value;
    }
  }
}

export function applyTransform(code: string, steps: TransformStep[]): TransformResult {
  let value = code;
  const trace: TransformTrace[] = [];
  for (const step of steps) {
    try {
      value = applyStep(value, step);
      trace.push({ step, output: value });
    } catch (e) {
      const error = (e as Error).message;
      trace.push({ step, output: value, error });
      return { input: code, output: value, trace, error };
    }
  }
  if (value.trim() === "") {
    return { input: code, output: value, trace, error: "Το αποτέλεσμα είναι κενό — ο κανόνας κόβει όλο τον κωδικό." };
  }
  return { input: code, output: value, trace };
}

export function buildSearchUrl(template: string, query: string): string | null {
  if (!template.includes("{query}")) return null;
  return template.replaceAll("{query}", encodeURIComponent(query));
}
