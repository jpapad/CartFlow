import type { AiUsage } from "@/lib/work/types";

/**
 * USD per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing (read 2026-12-16):
 * base input, 5-minute cache write, 1-hour cache write, cache read, output.
 * Only for showing what a request cost — the bill in the Claude Console is the authority.
 * An unknown model (e.g. after changing CARTFLOW_AI_MODEL) shows the token counts without a price.
 */
const PRICES: Record<string, { input: number; write5m: number; write1h: number; read: number; output: number }> = {
  "claude-opus-5-5": { input: 4, write5m: 5, write1h: 8, read: 0.2, output: 20 },
  "claude-sonnet-5-5": { input: 2, write5m: 2.5, write1h: 4, read: 0.1, output: 10 },
  // prompts up to 100k tokens (the category list keeps a request well below that)
  "claude-haiku-5-5": { input: 0.1, write5m: 0.125, write1h: 0.2, read: 0.01, output: 0.5 },
};
/** web search: $10 per 1,000 searches, on top of tokens (same page) */
const WEB_SEARCH_USD = 0.01;

type UsageLike = {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens?: number | null; ephemeral_1h_input_tokens?: number | null } | null;
  server_tool_use?: { web_search_requests?: number | null } | null;
};

export function aiUsage(model: string, u: UsageLike): AiUsage {
  const write1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const write5m = u.cache_creation?.ephemeral_5m_input_tokens ?? Math.max(0, (u.cache_creation_input_tokens ?? 0) - write1h);
  const read = u.cache_read_input_tokens ?? 0;
  const searches = u.server_tool_use?.web_search_requests ?? 0;
  const p = PRICES[model];
  const usd = p
    ? (u.input_tokens * p.input + write5m * p.write5m + write1h * p.write1h + read * p.read + u.output_tokens * p.output) / 1_000_000 +
      searches * WEB_SEARCH_USD
    : null;
  return {
    input: u.input_tokens,
    cacheWrite: write5m + write1h,
    cacheRead: read,
    output: u.output_tokens,
    ...(searches ? { webSearches: searches } : {}),
    usd: usd == null ? null : Math.round(usd * 10000) / 10000,
  };
}

/**
 * Gemini on Vertex AI, global endpoint, USD per million tokens, from
 * https://cloud.google.com/vertex-ai/generative-ai/pricing (read 2026-12-27). Output includes thinking.
 * 3.1 Pro: prompts ≤200k (ours are ~50k). 3.8 Flash: introductory price until 2026-12-31, then doubled.
 */
const GEMINI_PRICES: Record<string, { input: number; read: number; output: number; from?: string }[]> = {
  "gemini-3.1-pro-preview": [{ input: 2, read: 0.2, output: 12 }],
  "gemini-3.8-flash": [
    { input: 1.5, read: 0.15, output: 7.5, from: "2027-01-01" },
    { input: 0.75, read: 0.075, output: 3.75 },
  ],
};
/** grounding with Google Search: 5.000 free per month, then $14 / 1.000 — counted as paid (upper bound) */
const GROUNDING_USD = 0.014;

type GeminiUsageLike = {
  promptTokenCount?: number;
  cachedContentTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  toolUsePromptTokenCount?: number;
};

export function geminiUsage(model: string, u: GeminiUsageLike | undefined, searches = 0): AiUsage {
  const prompt = (u?.promptTokenCount ?? 0) + (u?.toolUsePromptTokenCount ?? 0);
  const read = u?.cachedContentTokenCount ?? 0;
  const input = Math.max(0, prompt - read);
  const output = (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0);
  const today = new Date().toISOString().slice(0, 10);
  const p = GEMINI_PRICES[model]?.find((x) => !x.from || today >= x.from);
  const usd = p ? (input * p.input + read * p.read + output * p.output) / 1_000_000 + searches * GROUNDING_USD : null;
  return {
    input,
    cacheWrite: 0,
    cacheRead: read,
    output,
    ...(searches ? { webSearches: searches } : {}),
    usd: usd == null ? null : Math.round(usd * 10000) / 10000,
  };
}
