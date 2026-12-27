import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { AnthropicVertex } from "@anthropic-ai/vertex-sdk";
import { GoogleAuth } from "google-auth-library";
import { getDb } from "@/lib/db";
import { aiUsage } from "./cost";
import { recordSpend, type SpendKind } from "./spend";
import { AI_MODEL_ID } from "./model";

/**
 * Which service runs the Claude requests:
 *  - "anthropic": the Anthropic API (ANTHROPIC_API_KEY in .env.local, server-side only)
 *  - "vertex":    the same Claude models through Google Cloud Vertex AI, billed to the Google Cloud
 *                 project (e.g. its free-trial credits). Auth = a Google service-account key file on
 *                 this Mac (only its PATH is kept in the DB, the key itself stays in the file and is read
 *                 server-side by google-auth-library), or else the Mac's Application Default Credentials
 *                 (`gcloud auth application-default login`). Project id and region are kept in the DB.
 *
 * With "vertex" chosen, a request that Google refuses or fails (no access, quota, credits over,
 * a safety refusal, network) is retried once on the Anthropic API when a key is configured —
 * work never stops because one provider is out. Every attempt is written to the spend ledger with
 * its provider, so the meter can count each balance separately.
 */

/** anthropic = Claude on the Anthropic API · vertex = Claude on Google Vertex AI · gemini = Google Gemini on Vertex AI */
export type Provider = "anthropic" | "vertex" | "gemini";

export type AiClient = {
  messages: Omit<Anthropic["messages"], "batches">;
  beta: { messages: Omit<Anthropic["beta"]["messages"], "batches"> };
};

export type ProviderSettings = {
  provider: Provider;
  vertexProject: string;
  vertexRegion: string;
  /** absolute path of a service-account key (.json); "" = Application Default Credentials */
  vertexKeyFile: string;
  /** Gemini model id (provider "gemini") */
  geminiModel: string;
};

const K_PROVIDER = "ai_provider";
const K_PROJECT = "vertex_project";
const K_REGION = "vertex_region";
const K_KEYFILE = "vertex_key_file";
const K_GEMINI_MODEL = "gemini_model";

export function providerSettings(): ProviderSettings {
  const db = getDb();
  const get = (k: string) => (db.prepare("SELECT value FROM meta WHERE key = ?").get(k) as { value: string } | undefined)?.value ?? null;
  return {
    provider: ((p) => (p === "vertex" || p === "gemini" ? p : "anthropic"))(get(K_PROVIDER)),
    vertexProject: get(K_PROJECT) ?? "",
    vertexRegion: get(K_REGION) || "global",
    vertexKeyFile: get(K_KEYFILE) ?? "",
    geminiModel: get(K_GEMINI_MODEL) ?? "",
  };
}

export function saveProviderSettings(s: ProviderSettings) {
  const db = getDb();
  const put = db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)");
  put.run(K_PROVIDER, s.provider);
  put.run(K_PROJECT, s.vertexProject.trim());
  put.run(K_REGION, s.vertexRegion.trim() || "global");
  put.run(K_KEYFILE, s.vertexKeyFile.trim());
  put.run(K_GEMINI_MODEL, s.geminiModel.trim());
  vertexClient = null;
}

export function anthropicConfigured(): boolean {
  return !!process.env.ANTHROPIC_API_KEY?.trim();
}

function vertexConfigured(s: ProviderSettings): boolean {
  return s.provider === "vertex" && /^[a-z][a-z0-9-]{4,29}$/.test(s.vertexProject);
}

/** some provider can run a request */
export function anyAiConfigured(): boolean {
  const s = providerSettings();
  return anthropicConfigured() || vertexConfigured(s) || geminiConfigured(s);
}

/** Gemini chosen and a Google project set */
export function geminiConfigured(s: ProviderSettings = providerSettings()): boolean {
  return s.provider === "gemini" && /^[a-z][a-z0-9-]{4,29}$/.test(s.vertexProject);
}

/**
 * Check a service-account key file WITHOUT exposing it: only `type`, `project_id` and `client_email`
 * leave this function (never the private key). Errors never quote the file's content.
 */
export function inspectKeyFile(file: string): { ok: true; projectId: string; email: string } | { ok: false; error: string } {
  const f = file.trim();
  if (!path.isAbsolute(f) || !f.toLowerCase().endsWith(".json")) return { ok: false, error: "Δώσε την πλήρη διαδρομή ενός αρχείου .json (π.χ. /Users/…/key.json)." };
  let size: number;
  try {
    const st = statSync(f);
    if (!st.isFile()) return { ok: false, error: "Η διαδρομή δεν είναι αρχείο." };
    size = st.size;
  } catch {
    return { ok: false, error: "Το αρχείο κλειδιού δεν βρέθηκε σε αυτή τη διαδρομή." };
  }
  if (size > 20_000) return { ok: false, error: "Το αρχείο είναι πολύ μεγάλο για κλειδί Google." };
  let j: { type?: unknown; project_id?: unknown; client_email?: unknown; private_key?: unknown };
  try {
    j = JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return { ok: false, error: "Το αρχείο δεν είναι έγκυρο JSON." };
  }
  if (j.type !== "service_account" || typeof j.private_key !== "string" || typeof j.project_id !== "string")
    return { ok: false, error: "Δεν είναι κλειδί service account της Google (λείπει type / project_id / private_key)." };
  return { ok: true, projectId: j.project_id, email: typeof j.client_email === "string" ? j.client_email : "" };
}

const SCOPE = "https://www.googleapis.com/auth/cloud-platform";

function makeVertex(project: string, region: string, keyFile: string, timeout: number, maxRetries: number): AnthropicVertex {
  return new AnthropicVertex({
    projectId: project,
    region: region || "global",
    maxRetries,
    timeout,
    ...(keyFile ? { googleAuth: new GoogleAuth({ keyFile, scopes: SCOPE }) } : {}),
  });
}

let vertexClient: { key: string; client: AnthropicVertex } | null = null;
function getVertex(s: ProviderSettings, timeout: number): AiClient {
  const key = `${s.vertexProject}|${s.vertexRegion}|${s.vertexKeyFile}|${timeout}`;
  if (vertexClient?.key !== key) vertexClient = { key, client: makeVertex(s.vertexProject, s.vertexRegion, s.vertexKeyFile, timeout, 2) };
  return vertexClient.client;
}

export type AttemptCtx = {
  client: AiClient;
  provider: Provider;
  /** write one response's cost to the ledger (call it for every message the attempt receives) */
  spend: (msg: { model: string; usage: Parameters<typeof aiUsage>[1] }) => ReturnType<typeof aiUsage>;
};

export class ProviderFailure extends Error {
  constructor(
    public readonly provider: Provider,
    public readonly cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

const label = (p: Provider) => (p === "vertex" ? "Google Vertex AI" : "Anthropic");

/**
 * Run `attempt` on the chosen provider; on Vertex failure or refusal, once more on Anthropic.
 * Returns the result plus which provider produced it and, when a fallback happened, why.
 * `attempt` must return the final message (its stop_reason is checked for a refusal).
 */
export async function runAi<T extends { stop_reason: string | null }>(
  kind: SpendKind,
  itemId: number | null,
  timeout: number,
  attempt: (ctx: AttemptCtx) => Promise<T>,
): Promise<{ msg: T; provider: Provider; switched: string | null }> {
  const s = providerSettings();
  const ctx = (provider: Provider, client: AiClient): AttemptCtx => ({
    client,
    provider,
    spend: (msg) => {
      const u = aiUsage(msg.model, msg.usage);
      recordSpend(kind, itemId, msg.model, u, provider);
      return u;
    },
  });

  if (vertexConfigured(s)) {
    let why: string;
    try {
      const msg = await attempt(ctx("vertex", getVertex(s, timeout)));
      if (msg.stop_reason !== "refusal" || !anthropicConfigured()) return { msg, provider: "vertex", switched: null };
      why = "το μοντέλο στο Google αρνήθηκε το αίτημα";
    } catch (e) {
      if (!anthropicConfigured()) throw new ProviderFailure("vertex", e);
      why = vertexReason(e);
    }
    const msg = await attempt(ctx("anthropic", new Anthropic({ maxRetries: 2, timeout })));
    return { msg, provider: "anthropic", switched: `Το ${label("vertex")} απέτυχε (${why}) — έγινε με ${label("anthropic")}.` };
  }

  if (!anthropicConfigured()) throw new ProviderFailure("anthropic", new Error("not_configured"));
  const msg = await attempt(ctx("anthropic", new Anthropic({ maxRetries: 2, timeout })));
  return { msg, provider: "anthropic", switched: null };
}

/** short Greek reason for a failed Vertex request (shown to the operator) */
export function vertexReason(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return "η Google δεν δέχτηκε τα στοιχεία σύνδεσης (401) — έλεγξε το αρχείο κλειδιού";
  if (e instanceof Anthropic.PermissionDeniedError)
    return "χωρίς πρόσβαση (403) — ενεργοποίησε το Vertex AI API και το Claude στο Model Garden, και δώσε στο service account τον ρόλο «Vertex AI User»";
  if (e instanceof Anthropic.NotFoundError) return "το μοντέλο δεν βρέθηκε στο Vertex (404) — ενεργοποίησέ το στο Model Garden ή άλλαξε περιοχή";
  if (e instanceof Anthropic.RateLimitError)
    return /Quota exceeded/i.test(e.message)
      ? "η Google δεν έχει δώσει quota για το Claude σε αυτό το project (429) — ζήτα αύξηση στο IAM & Admin → Quotas (global_online_prediction_requests_per_base_model, anthropic-claude-opus)"
      : "όριο αιτημάτων της Google (429) — δοκίμασε σε λίγο";
  if (e instanceof Anthropic.BadRequestError) return `το αίτημα απορρίφθηκε (400): ${e.message.slice(0, 200)}`;
  if (e instanceof Anthropic.APIConnectionError) {
    // the Vertex client reports a missing / expired Google login as a connection error
    const all = `${e.message} ${e.cause instanceof Error ? e.cause.message : ""}`;
    if (/Google OAuth credentials|default credentials|invalid_grant|reauth|credential file/i.test(all))
      return "η σύνδεση με τη Google απέτυχε — έλεγξε το αρχείο κλειδιού (ή τρέξε gcloud auth application-default login)";
    return "δεν ήταν δυνατή η σύνδεση με τη Google";
  }
  if (e instanceof Anthropic.APIError) return `σφάλμα ${e.status ?? "?"}: ${e.message.slice(0, 200)}`;
  const m = e instanceof Error ? e.message : String(e);
  if (/default credentials|Could not load the default credentials|invalid_grant|reauth/i.test(m))
    return "η σύνδεση με τη Google απέτυχε — έλεγξε το αρχείο κλειδιού (ή τρέξε gcloud auth application-default login)";
  return m.slice(0, 200);
}

/** server-side refusal fallback is an Anthropic-API feature; on Vertex the provider fallback above covers refusals */
export function fallbackParams(p: Provider): { betas: ["server-side-fallback-2026-07-01"]; fallbacks: "default" } | Record<string, never> {
  return p === "anthropic" ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {};
}

/**
 * One tiny request straight to Vertex (no fallback), to check project, login and model access.
 * Costs a fraction of a cent; recorded in the ledger like any other request.
 */
export async function testVertex(
  project: string,
  region: string,
  keyFile: string,
): Promise<{ ok: true; model: string } | { ok: false; error: string }> {
  try {
    const client = makeVertex(project.trim(), region.trim(), keyFile.trim(), 60_000, 0);
    const m = await client.messages.create({
      model: AI_MODEL_ID,
      max_tokens: 200,
      output_config: { effort: "low" },
      messages: [{ role: "user", content: "Απάντησε μόνο: OK" }],
    });
    recordSpend("test", null, m.model, aiUsage(m.model, m.usage), "vertex");
    return { ok: true, model: m.model };
  } catch (e) {
    return { ok: false, error: vertexReason(e) };
  }
}
