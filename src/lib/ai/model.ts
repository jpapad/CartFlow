/** the Claude model CartFlow uses (same id on the Anthropic API and on Vertex AI) */
export const AI_MODEL_ID = process.env.CARTFLOW_AI_MODEL?.trim() || "claude-opus-5-5";
