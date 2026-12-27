"use server";

import { z } from "zod";
import {
  anthropicConfigured,
  inspectKeyFile,
  providerSettings,
  saveProviderSettings,
  testVertex,
  type Provider,
  type ProviderSettings,
} from "@/lib/ai/provider";
import { DEFAULT_GEMINI_MODEL, GEMINI_MODELS, testGemini } from "@/lib/ai/gemini";
import { creditStatus, setCreditBalance, type CreditStatus } from "@/lib/ai/spend";
import type { ActionResult } from "./opencart";

export type AiMeter = {
  settings: ProviderSettings;
  anthropicKey: boolean;
  /** the provider that runs requests now (vertex / gemini only when the Google project is set) */
  active: Provider;
  /** whose balance the active provider spends: Anthropic, or Google Cloud (vertex + gemini) */
  wallet: "anthropic" | "vertex";
  anthropic: CreditStatus;
  vertex: CreditStatus;
  geminiModels: { id: string; label: string }[];
};

function meter(): AiMeter {
  const settings = providerSettings();
  const active: Provider = settings.provider !== "anthropic" && settings.vertexProject ? settings.provider : "anthropic";
  return {
    settings: { ...settings, geminiModel: settings.geminiModel || DEFAULT_GEMINI_MODEL },
    anthropicKey: anthropicConfigured(),
    active,
    wallet: active === "anthropic" ? "anthropic" : "vertex",
    anthropic: creditStatus("anthropic"),
    vertex: creditStatus("vertex"),
    geminiModels: GEMINI_MODELS.map((m) => ({ id: m.id, label: m.label })),
  };
}

const fail = (e: unknown, msg = "Απρόσμενο σφάλμα."): { ok: false; error: string } => ({ ok: false, error: e instanceof Error ? e.message : msg });

export async function creditStatusAction(): Promise<ActionResult<AiMeter>> {
  try {
    return { ok: true, data: meter() };
  } catch (e) {
    return fail(e);
  }
}

const providerZ = z.enum(["anthropic", "vertex", "gemini"]);
const walletZ = z.enum(["anthropic", "vertex"]);
const geminiModelZ = z.enum(GEMINI_MODELS.map((m) => m.id) as [string, ...string[]]);

/** The balance the user reads in the Claude Console / Google Cloud Billing — the meter counts down from it. */
export async function setCreditBalanceAction(usd: number, wallet: "anthropic" | "vertex" = "anthropic"): Promise<ActionResult<AiMeter>> {
  try {
    setCreditBalance(z.number().finite().min(0).max(100_000).parse(usd), walletZ.parse(wallet));
    return { ok: true, data: meter() };
  } catch (e) {
    return e instanceof z.ZodError ? { ok: false, error: "Δώσε ένα ποσό σε δολάρια, π.χ. 25,40." } : fail(e);
  }
}

// Google Cloud project ids: 6–30 chars, lowercase letters, digits, hyphens, starting with a letter
const projectZ = z.string().trim().regex(/^[a-z][a-z0-9-]{4,29}$/, "Το Project ID είναι 6–30 πεζά λατινικά/αριθμοί/παύλες (π.χ. my-project-123456).");
const regionZ = z.string().trim().regex(/^[a-z0-9-]{2,30}$/, "Μη έγκυρη περιοχή.");

type VertexInput = { vertexProject: string; vertexRegion: string; vertexKeyFile: string; geminiModel?: string };

/** key file given → checked and its project id used when the field is empty (the key never leaves the server) */
function resolveVertex(input: VertexInput): { project: string; region: string; keyFile: string } {
  const keyFile = input.vertexKeyFile.trim();
  let project = input.vertexProject.trim();
  if (keyFile) {
    const k = inspectKeyFile(keyFile);
    if (!k.ok) throw new Error(k.error);
    if (!project) project = k.projectId;
  }
  return { project: projectZ.parse(project), region: regionZ.parse(input.vertexRegion.trim() || "global"), keyFile };
}

export async function saveProviderAction(input: { provider: Provider } & VertexInput): Promise<ActionResult<AiMeter>> {
  try {
    const provider = providerZ.parse(input.provider);
    if (provider !== "anthropic") {
      const v = resolveVertex(input);
      const cur = providerSettings();
      const geminiModel = input.geminiModel ? geminiModelZ.parse(input.geminiModel) : cur.geminiModel;
      saveProviderSettings({ provider, vertexProject: v.project, vertexRegion: v.region, vertexKeyFile: v.keyFile, geminiModel });
    } else {
      const cur = providerSettings();
      saveProviderSettings({ ...cur, provider });
    }
    return { ok: true, data: meter() };
  } catch (e) {
    return e instanceof z.ZodError ? { ok: false, error: e.issues[0]?.message ?? "Μη έγκυρη ρύθμιση." } : fail(e);
  }
}

/** what the key file is for (project, service account) — never its secret part */
export async function inspectKeyFileAction(file: string): Promise<ActionResult<{ projectId: string; email: string }>> {
  try {
    const k = inspectKeyFile(z.string().max(500).parse(file));
    return k.ok ? { ok: true, data: { projectId: k.projectId, email: k.email } } : { ok: false, error: k.error };
  } catch (e) {
    return fail(e);
  }
}

/** one tiny request to the chosen Google model (Claude on Vertex, or Gemini) */
export async function testVertexAction(input: VertexInput & { provider: Provider }): Promise<ActionResult<{ model: string }>> {
  try {
    const v = resolveVertex(input);
    const r =
      input.provider === "gemini"
        ? await testGemini(v.project, v.region, v.keyFile, geminiModelZ.parse(input.geminiModel || DEFAULT_GEMINI_MODEL))
        : await testVertex(v.project, v.region, v.keyFile);
    return r.ok ? { ok: true, data: { model: r.model } } : { ok: false, error: r.error };
  } catch (e) {
    return e instanceof z.ZodError ? { ok: false, error: e.issues[0]?.message ?? "Μη έγκυρο Project ID." } : fail(e);
  }
}
