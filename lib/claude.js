// Claude API client for the Telegram bot.
//
//   ANTHROPIC_API_KEY  API key from the Claude Console (billed per use)
//   ANTHROPIC_MODEL    optional; when unset, the newest Claude Opus model is used

import Anthropic from "@anthropic-ai/sdk";

let client = null;
let modelPromise = null;

export function hasClaude(env = process.env) {
  return Boolean((env.ANTHROPIC_API_KEY || "").trim());
}

export function claude() {
  if (!client) client = new Anthropic({ maxRetries: 2 });
  return client;
}

// Picks the model once per function instance.
export function model() {
  const fixed = (process.env.ANTHROPIC_MODEL || "").trim();
  if (fixed) return Promise.resolve(fixed);
  if (!modelPromise) {
    modelPromise = (async () => {
      const opus = [];
      for await (const m of claude().models.list()) {
        if (m.id.startsWith("claude-opus-")) opus.push(m);
      }
      if (!opus.length) throw new Error("Không tìm thấy model Claude Opus nào cho API key này. Đặt ANTHROPIC_MODEL trong Vercel.");
      opus.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      return opus[0].id;
    })().catch((e) => {
      modelPromise = null;
      throw e;
    });
  }
  return modelPromise;
}

// One Messages API call. Safety declines are retried server-side on the model
// Anthropic recommends for that case ("default" fallbacks).
export async function ask(params) {
  return claude().beta.messages.create({
    model: await model(),
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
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
