// Telegram bot webhook.
//
// GET  /api/telegram  -> points the bot's webhook at this deployment and shows
//                        which settings are present (never their values).
// POST /api/telegram  -> updates from Telegram (checked with the secret token).

import { waitUntil } from "@vercel/functions";
import { botToken, webhookSecret, isAllowed, allowedIds, reportChatIds, tg, sendText, keepTyping } from "../lib/telegram.js";
import { hasClaude } from "../lib/claude.js";
import { answer } from "../lib/assistant.js";
import { sendReport } from "../lib/report.js";

function json(status, body) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function publicUrl(request) {
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || new URL(request.url).host;
  return `https://${host}/api/telegram`;
}

const HELP = `Lệnh:
/report - gửi Marketing report mới nhất
/id - xem ID Telegram của bạn
Hoặc hỏi thẳng, ví dụ: "Hôm qua team sale có gì mới?"`;

function idNote(msg) {
  const user = msg.from?.id;
  const chat = msg.chat?.id;
  const lines = [`ID Telegram của bạn: ${user}`];
  if (chat !== user) lines.push(`ID nhóm này: ${chat}`);
  lines.push("Thêm ID vào biến TELEGRAM_ALLOWED_IDS trong Vercel để dùng bot.");
  return lines.join("\n");
}

async function handleMessage(msg) {
  const text = (msg.text || "").trim();
  if (!text) return;
  const chatId = msg.chat.id;
  const isPrivate = msg.chat.type === "private";
  const command = text.startsWith("/") ? text.split(/[\s@]/)[0].toLowerCase() : null;
  const allowed = isAllowed(msg.from?.id);

  if (command === "/id" || (command === "/start" && !allowed)) {
    await sendText(chatId, idNote(msg));
    return;
  }
  // Groups: only /id. Answers about Slack go to private chats only.
  if (!isPrivate) return;
  if (!allowed) {
    await sendText(chatId, idNote(msg));
    return;
  }
  if (command === "/start" || command === "/help") {
    await sendText(chatId, `Chào bạn. ${HELP}`);
    return;
  }

  const stop = keepTyping(chatId);
  try {
    if (command === "/report") {
      await sendReport([String(chatId)], { mode: "latest" });
      return;
    }
    if (!hasClaude()) {
      await sendText(chatId, "Chưa có ANTHROPIC_API_KEY trong Vercel nên bot chưa trả lời câu hỏi được. Lệnh /report vẫn dùng được.", { replyTo: msg.message_id });
      return;
    }
    const replied = msg.reply_to_message;
    const context = replied?.from?.is_bot ? replied.text || replied.caption : undefined;
    const reply = await answer(text, { context });
    await sendText(chatId, reply, { replyTo: msg.message_id });
  } catch (e) {
    console.error(e);
    await sendText(chatId, `Có lỗi: ${e?.message || e}`, { replyTo: msg.message_id }).catch(() => {});
  } finally {
    stop();
  }
}

export async function POST(request) {
  const token = botToken();
  if (!token) return json(503, { ok: false, error: "TELEGRAM_BOT_TOKEN is not set" });
  if (request.headers.get("x-telegram-bot-api-secret-token") !== webhookSecret(token)) {
    return json(401, { ok: false });
  }
  const update = await request.json().catch(() => null);
  const msg = update?.message;
  // Answer Telegram at once; the work continues in the background.
  if (msg) waitUntil(handleMessage(msg).catch((e) => console.error(e)));
  return json(200, { ok: true });
}

export async function GET(request) {
  const token = botToken();
  const status = {
    telegram_token: Boolean(token),
    anthropic_key: hasClaude(),
    allowed_ids: allowedIds().length,
    report_chats: reportChatIds().length,
  };
  if (!token) return json(200, { ...status, webhook: "chưa đặt: thiếu TELEGRAM_BOT_TOKEN" });
  try {
    const me = await tg("getMe");
    const url = publicUrl(request);
    await tg("setWebhook", {
      url,
      secret_token: webhookSecret(token),
      allowed_updates: ["message"],
      drop_pending_updates: true,
    });
    await tg("setMyCommands", {
      commands: [
        { command: "report", description: "Gửi Marketing report mới nhất" },
        { command: "id", description: "Xem ID Telegram" },
        { command: "help", description: "Cách dùng" },
      ],
    }).catch(() => {});
    return json(200, { ...status, bot: `@${me.username}`, webhook: url });
  } catch (e) {
    return json(200, { ...status, webhook: `lỗi: ${e.message}` });
  }
}
