// Telegram Bot API helpers and bot settings read from environment variables.
//
//   TELEGRAM_BOT_TOKEN        token from @BotFather (required)
//   TELEGRAM_ALLOWED_IDS      Telegram user ids allowed to use the bot, comma separated
//   TELEGRAM_REPORT_CHAT_IDS  chats that get the morning report (default: TELEGRAM_ALLOWED_IDS)

import { createHash } from "node:crypto";

const MAX_TEXT = 4000; // Telegram limit is 4096 characters per message

export function botToken(env = process.env) {
  return (env.TELEGRAM_BOT_TOKEN || "").trim();
}

function idList(value) {
  return String(value || "")
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((s) => /^-?\d+$/.test(s));
}

export function allowedIds(env = process.env) {
  return idList(env.TELEGRAM_ALLOWED_IDS);
}

export function reportChatIds(env = process.env) {
  const list = idList(env.TELEGRAM_REPORT_CHAT_IDS);
  return list.length ? list : allowedIds(env);
}

export function isAllowed(userId, env = process.env) {
  return allowedIds(env).includes(String(userId));
}

// Secret that Telegram sends back in X-Telegram-Bot-Api-Secret-Token on every
// webhook call. Derived from the bot token, so there is no extra variable to set.
export function webhookSecret(token = botToken()) {
  return createHash("sha256").update(`usf-telegram-webhook:${token}`).digest("hex").slice(0, 48);
}

export class TelegramError extends Error {}

export async function tg(method, params = {}, token = botToken()) {
  if (!token) throw new TelegramError("Chưa có TELEGRAM_BOT_TOKEN trong Vercel.");
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
  if (!data.ok) throw new TelegramError(`${method}: ${data.description || "lỗi không rõ"}`);
  return data.result;
}

// Splits long text on line breaks so each piece fits in one Telegram message.
export function splitText(text, max = MAX_TEXT) {
  const out = [];
  let rest = String(text || "").trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(" ", max);
    if (cut < max * 0.5) cut = max;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

// Plain text only (no parse_mode), so nothing in the text can break formatting.
export async function sendText(chatId, text, { replyTo } = {}) {
  const parts = splitText(text);
  for (let i = 0; i < parts.length; i++) {
    await tg("sendMessage", {
      chat_id: chatId,
      text: parts[i],
      link_preview_options: { is_disabled: true },
      ...(i === 0 && replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
    });
  }
}

export async function sendDocument(chatId, buf, filename, { caption, mimeType = "application/pdf" } = {}, token = botToken()) {
  if (!token) throw new TelegramError("Chưa có TELEGRAM_BOT_TOKEN trong Vercel.");
  const form = new FormData();
  form.set("chat_id", String(chatId));
  if (caption) form.set("caption", caption.slice(0, 1000));
  form.set("document", new Blob([buf], { type: mimeType }), filename);
  const res = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: "POST", body: form });
  const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
  if (!data.ok) throw new TelegramError(`sendDocument: ${data.description || "lỗi không rõ"}`);
  return data.result;
}

// Shows "typing…" in the chat until stop() is called.
export function keepTyping(chatId) {
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    tg("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
  };
  tick();
  const timer = setInterval(tick, 4500);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
