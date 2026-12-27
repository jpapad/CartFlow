import "server-only";
import { ApiError, GoogleGenAI, ThinkingLevel, type GenerateContentResponse, type Part } from "@google/genai";
import { z } from "zod";
import type { AiUsage } from "@/lib/work/types";
import { geminiUsage } from "./cost";
import { providerSettings } from "./provider";
import { recordSpend, type SpendKind } from "./spend";

/**
 * Google Gemini through Vertex AI, with the same Google service-account key / project as provider.ts.
 * Gemini is Google's own model, so it runs on the project's credits and has default quota (unlike the
 * partner Claude models). The key never leaves the server: google-auth-library reads the key file.
 *
 * Caching: Gemini caches a repeated prompt prefix implicitly (no cache_control), so the system text with
 * the ~1.700 categories goes FIRST and stays byte-identical across products — later products within a
 * few minutes are billed at the cached-input rate (usageMetadata.cachedContentTokenCount).
 */

export const GEMINI_MODELS = [
  // first = default: in tests it stayed closer to the sources (fewer invented claims) than 3.1 Pro
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (προτεινόμενο)" },
  { id: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro (preview, πιο «διαφημιστικό»)" },
] as const;
export const DEFAULT_GEMINI_MODEL = GEMINI_MODELS[0].id;

let cached: { key: string; ai: GoogleGenAI } | null = null;
function client(): { ai: GoogleGenAI; model: string } {
  const s = providerSettings();
  if (!s.vertexProject) throw new GeminiError("Λείπει το Google Cloud Project ID / αρχείο κλειδιού (πάνω δεξιά, στο υπόλοιπο AI).");
  const key = `${s.vertexProject}|${s.vertexRegion}|${s.vertexKeyFile}`;
  if (cached?.key !== key) {
    cached = {
      key,
      ai: new GoogleGenAI({
        vertexai: true,
        project: s.vertexProject,
        location: s.vertexRegion || "global",
        ...(s.vertexKeyFile
          ? { googleAuthOptions: { keyFile: s.vertexKeyFile, scopes: ["https://www.googleapis.com/auth/cloud-platform"] } }
          : {}),
      }),
    };
  }
  return { ai: cached.ai, model: s.geminiModel || DEFAULT_GEMINI_MODEL };
}

export class GeminiError extends Error {}

/** short Greek reason for a failed Gemini request */
export function geminiReason(e: unknown): string {
  if (e instanceof GeminiError) return e.message;
  if (e instanceof ApiError) {
    const m = e.message.slice(0, 200);
    if (e.status === 429) return "όριο αιτημάτων της Google (429) — δοκίμασε σε λίγο";
    if (e.status === 401) return "η Google δεν δέχτηκε τα στοιχεία σύνδεσης (401) — έλεγξε το αρχείο κλειδιού";
    if (e.status === 403) return "χωρίς πρόσβαση (403) — έλεγξε ότι το service account έχει ρόλο «Vertex AI User» και ότι το billing είναι ενεργό";
    if (e.status === 404) return "το μοντέλο δεν βρέθηκε ή δεν είναι διαθέσιμο στο project (404)";
    return `σφάλμα Google ${e.status}: ${m}`;
  }
  const m = e instanceof Error ? e.message : String(e);
  if (/credential|invalid_grant|ENOENT|key file/i.test(m)) return "η σύνδεση με τη Google απέτυχε — έλεγξε το αρχείο κλειδιού";
  if (/fetch failed|ECONN|ETIMEDOUT|ENOTFOUND/i.test(m)) return "δεν ήταν δυνατή η σύνδεση με τη Google";
  return m.slice(0, 200);
}

function record(kind: SpendKind, itemId: number | null, model: string, r: GenerateContentResponse, searches = 0): AiUsage {
  const u = geminiUsage(model, r.usageMetadata, searches);
  recordSpend(kind, itemId, model, u, "gemini");
  return u;
}

function finish(r: GenerateContentResponse): string {
  const c = r.candidates?.[0];
  const reason = c?.finishReason;
  if (r.promptFeedback?.blockReason) throw new GeminiError(`η Google μπλόκαρε το αίτημα (${r.promptFeedback.blockReason})`);
  if (reason === "MAX_TOKENS") throw new GeminiError("η απάντηση κόπηκε (όριο μήκους) — δοκίμασε ξανά");
  if (reason && reason !== "STOP") throw new GeminiError(`η Google σταμάτησε την απάντηση (${reason})`);
  const text = r.text ?? "";
  if (!text.trim()) throw new GeminiError("κενή απάντηση από τη Google");
  return text;
}

/** One structured-output request: the answer is validated against `schema` (zod). */
export async function geminiJson<S extends z.ZodType>(opts: {
  kind: SpendKind;
  itemId: number | null;
  system: string;
  text: string;
  imageJpeg?: Buffer | null;
  schema: S;
  thinking: "low" | "high";
  maxOutput: number;
}): Promise<{ data: z.infer<S>; usage: AiUsage; model: string }> {
  const { ai, model } = client();
  const parts: Part[] = [];
  if (opts.imageJpeg) parts.push({ inlineData: { mimeType: "image/jpeg", data: opts.imageJpeg.toString("base64") } });
  parts.push({ text: opts.text });

  const r = await ai.models.generateContent({
    model,
    contents: [{ role: "user", parts }],
    config: {
      systemInstruction: opts.system,
      responseMimeType: "application/json",
      responseJsonSchema: z.toJSONSchema(opts.schema, { target: "draft-7" }),
      thinkingConfig: { thinkingLevel: opts.thinking === "low" ? ThinkingLevel.LOW : ThinkingLevel.HIGH },
      maxOutputTokens: opts.maxOutput,
    },
  });
  const usage = record(opts.kind, opts.itemId, model, r);
  const text = finish(r);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new GeminiError("η απάντηση του Gemini δεν ήταν έγκυρο JSON — δοκίμασε ξανά");
  }
  const parsed = opts.schema.safeParse(json);
  if (!parsed.success) throw new GeminiError("η απάντηση του Gemini δεν είχε την αναμενόμενη μορφή — δοκίμασε ξανά");
  return { data: parsed.data, usage, model };
}

/** Free-text request with Google Search grounding (used to find a brand's official site). */
export async function geminiSearchText(opts: { kind: SpendKind; prompt: string; maxOutput: number }): Promise<{ text: string; model: string }> {
  const { ai, model } = client();
  const r = await ai.models.generateContent({
    model,
    contents: [{ role: "user", parts: [{ text: opts.prompt }] }],
    config: {
      tools: [{ googleSearch: {} }],
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      maxOutputTokens: opts.maxOutput,
    },
  });
  const searches = r.candidates?.[0]?.groundingMetadata?.webSearchQueries?.length ? 1 : 0;
  record(opts.kind, null, model, r, searches);
  return { text: finish(r), model };
}

/** One tiny request with explicit settings (before saving them): checks key, project and model access. */
export async function testGemini(
  project: string,
  region: string,
  keyFile: string,
  model: string,
): Promise<{ ok: true; model: string } | { ok: false; error: string }> {
  try {
    const ai = new GoogleGenAI({
      vertexai: true,
      project,
      location: region || "global",
      ...(keyFile ? { googleAuthOptions: { keyFile, scopes: ["https://www.googleapis.com/auth/cloud-platform"] } } : {}),
    });
    const r = await ai.models.generateContent({
      model,
      contents: [{ role: "user", parts: [{ text: "Απάντησε μόνο: OK" }] }],
      config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }, maxOutputTokens: 300 },
    });
    record("test", null, model, r);
    return { ok: true, model: r.modelVersion || model };
  } catch (e) {
    return { ok: false, error: geminiReason(e) };
  }
}
