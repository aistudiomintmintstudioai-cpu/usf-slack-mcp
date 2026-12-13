// Telegram helpers: bot token, Bot API calls, sending text and files,
// which chats the bot works in.
//
// Bot token: put it in a Vercel environment variable (TELEGRAM_BOT_TOKEN is
// the usual name, but any name works: every env var is scanned for a value
// that looks like a Telegram bot token).
//
// Chats: the bot only answers and posts in the chats listed in
// config/telegram.json ("chats") or in the TELEGRAM_CHAT_ID env var
// (comma separated). Anywhere else it only tells people the chat's id.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const TOKEN_RE = /^\d{6,12}:[A-Za-z0-9_-]{30,}$/;

export function findBotToken(env = process.env) {
  const direct = (env.TELEGRAM_BOT_TOKEN || "").trim();
  if (TOKEN_RE.test(direct)) return direct;
  for (const [name, value] of Object.entries(env)) {
    if (typeof value !== "string" || /^(npm_|VERCEL_)/i.test(name)) continue;
    const v = value.trim();
    if (TOKEN_RE.test(v)) return v;
  }
  return null;
}

export class TelegramError extends Error {}

function requireToken() {
  const token = findBotToken();
  if (!token) {
    throw new TelegramError(
      "Chưa có token bot Telegram. Tạo bot với @BotFather rồi dán token vào biến môi trường TELEGRAM_BOT_TOKEN trên Vercel (Settings → Environment Variables), sau đó Redeploy."
    );
  }
  return token;
}

function derive(label) {
  return createHash("sha256").update(`${label}:${requireToken()}`).digest("hex");
}

// Secret Telegram sends back on every webhook call (header
// X-Telegram-Bot-Api-Secret-Token). Derived from the token: nothing to set.
export function webhookSecret() {
  return derive("usf-telegram-webhook").slice(0, 48);
}

// Key in the Slack Events URL. Derived from the token: nothing to set.
export function slackEventsKey() {
  return derive("usf-slack-events").slice(0, 32);
}

// ---------- config ----------

let fileConfig = null;
function loadFileConfig() {
  if (fileConfig) return fileConfig;
  try {
    fileConfig = JSON.parse(readFileSync(new URL("../config/telegram.json", import.meta.url), "utf8"));
  } catch {
    fileConfig = {};
  }
  return fileConfig;
}

export function telegramConfig(env = process.env) {
  const cfg = loadFileConfig();
  const fromEnv = String(env.TELEGRAM_CHAT_ID || "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const chats = [...new Set([...(cfg.chats || []).map(String), ...fromEnv])];
  // Chats that get the morning Marketing report and, in a private chat,
  // free questions across every Slack workspace (TELEGRAM_MARKETING_CHAT_ID,
  // comma separated, or "marketing_chats" in config/telegram.json).
  const marketingChats = [
    ...new Set([
      ...(cfg.marketing_chats || []).map(String),
      ...String(env.TELEGRAM_MARKETING_CHAT_ID || "")
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ]),
  ];
  return {
    chats,
    marketingChats,
    defaultChat: chats[0] || null,
    forwardChat: cfg.forward_chat ? String(cfg.forward_chat) : null,
    reportChat: cfg.report_chat ? String(cfg.report_chat) : null,
    forward: cfg.forward || [{ workspace: "usf-hub", channel: "00-general" }],
    qaWorkspace: cfg.qa_workspace || "usf-hub",
  };
}

export function isAllowedChat(chatId) {
  const cfg = telegramConfig();
  return cfg.chats.includes(String(chatId)) || cfg.marketingChats.includes(String(chatId));
}

export function isMarketingChat(chatId) {
  return telegramConfig().marketingChats.includes(String(chatId));
}

export function resolveChat(chat) {
  const cfg = telegramConfig();
  if (chat !== undefined && chat !== null && String(chat).trim()) {
    const c = String(chat).trim();
    if (!cfg.chats.includes(c)) {
      throw new TelegramError(`Nhóm ${c} chưa được bật cho bot. Các nhóm đã bật: ${cfg.chats.join(", ") || "(chưa có)"}.`);
    }
    return c;
  }
  if (!cfg.defaultChat) {
    throw new TelegramError(
      "Chưa bật nhóm Telegram nào. Thêm bot vào nhóm, gõ /id trong nhóm để lấy mã nhóm, rồi thêm mã đó vào config/telegram.json."
    );
  }
  return cfg.defaultChat;
}

// ---------- Bot API ----------

export async function tgApi(method, params = {}) {
  const token = requireToken();
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
  if (!data.ok) throw new TelegramError(`Telegram ${method}: ${data.description || "lỗi"}`);
  return data.result;
}

async function tgUpload(method, field, { buf, filename, mime }, params = {}) {
  const token = requireToken();
  const form = new FormData();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") form.set(k, String(v));
  }
  form.set(field, new Blob([buf], { type: mime || "application/octet-stream" }), filename || "file");
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", body: form });
  const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
  if (!data.ok) throw new TelegramError(`Telegram ${method}: ${data.description || "lỗi"}`);
  return data.result;
}

let meCache = null;
export async function getMe() {
  if (!meCache) meCache = await tgApi("getMe");
  return meCache;
}

const MAX_TEXT = 4000;

// Split long text on line breaks so each piece fits one Telegram message.
export function splitText(text, max = MAX_TEXT) {
  const out = [];
  let cur = "";
  for (const line of String(text).split("\n")) {
    if (line.length > max) {
      if (cur) out.push(cur), (cur = "");
      for (let i = 0; i < line.length; i += max) out.push(line.slice(i, i + max));
      continue;
    }
    const next = cur ? `${cur}\n${line}` : line;
    if (next.length > max) {
      out.push(cur);
      cur = line;
    } else cur = next;
  }
  if (cur.trim()) out.push(cur);
  return out.length ? out : [""];
}

// Plain text (no Markdown), so names and numbers never break formatting.
export async function sendText(chatId, text, { replyTo } = {}) {
  const parts = splitText(text);
  const sent = [];
  for (let i = 0; i < parts.length; i++) {
    sent.push(
      await tgApi("sendMessage", {
        chat_id: chatId,
        text: parts[i],
        link_preview_options: { is_disabled: true },
        ...(i === 0 && replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
      })
    );
  }
  return sent;
}

export async function sendDocument(chatId, file, caption) {
  return tgUpload("sendDocument", "document", file, { chat_id: chatId, caption: caption ? String(caption).slice(0, 1024) : undefined });
}

export async function sendPhoto(chatId, file, caption) {
  return tgUpload("sendPhoto", "photo", file, { chat_id: chatId, caption: caption ? String(caption).slice(0, 1024) : undefined });
}

export async function sendTyping(chatId, action = "typing") {
  try {
    await tgApi("sendChatAction", { chat_id: chatId, action });
  } catch {
    // not important
  }
}

export function productionBase(request) {
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || (request ? new URL(request.url).host : "");
  return host ? `https://${host.replace(/^https?:\/\//, "")}` : null;
}

export async function ensureWebhook(base) {
  const url = `${base}/api/telegram`;
  const info = await tgApi("getWebhookInfo");
  if (info.url !== url) {
    await tgApi("setWebhook", {
      url,
      secret_token: webhookSecret(),
      allowed_updates: ["message", "edited_message"],
      drop_pending_updates: true,
    });
    return { url, changed: true };
  }
  return { url, changed: false, info };
}
