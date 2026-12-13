// One Claude Messages API call for the Marketing report summary and the
// all-workspace Q&A. Uses the same model setting as the Hub assistant
// (ANTHROPIC_MODEL), and the server-side refusal fallback where supported.

import Anthropic from "@anthropic-ai/sdk";
import { assistantEnabled, assistantModel } from "./assistant.js";

const FALLBACK_MODELS = /^claude-(opus-5-5|opus-5|fable-5-[12]|sonnet-5-5)$/;
let client = null;

export const hasClaude = assistantEnabled;

export async function ask(params) {
  if (!client) client = new Anthropic({ maxRetries: 2 });
  const model = assistantModel();
  return client.beta.messages.create({
    model,
    ...(FALLBACK_MODELS.test(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {}),
    ...params,
  });
}

export function textOf(message) {
  return (message.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}
