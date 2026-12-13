// Telegram bot endpoint.
//   GET  /api/telegram  -> connects the bot to this server (sets the webhook) and shows its status.
//   POST /api/telegram  -> updates from Telegram (checked with the secret header).

import { timingSafeEqual } from "node:crypto";
import { waitUntil } from "@vercel/functions";
import {
  findBotToken,
  webhookSecret,
  slackEventsKey,
  telegramConfig,
  isAllowedChat,
  isMarketingChat,
  getMe,
  sendText,
  sendDocument,
  sendTyping,
  productionBase,
  ensureWebhook,
} from "../lib/telegram.js";
import { guestSummary, formatGuestSummary, latestReportFile, downloadSlackFile } from "../lib/hub.js";
import { assistantEnabled, answerQuestion } from "../lib/assistant.js";
import { answer as answerAll } from "../lib/assistant-all.js";
import { sendReport as sendMarketingReport } from "../lib/marketing.js";

const HELP = `Bot USofa Hub
/khach – khách tới Hub hôm nay (/khach qua: hôm qua)
/report – Hub report mới nhất (PDF)
/hoi <câu hỏi> – hỏi số liệu Hub, ví dụ: /hoi hôm nay bao nhiêu khách
/id – mã của nhóm này
Trong tin nhắn riêng với bot thì cứ hỏi thẳng, không cần /hoi.`;

const MARKETING_HELP = `
/marketing – Marketing report mới nhất (tóm tắt chữ lớn và PDF)
Report Marketing tự gửi lúc 8:00 mỗi sáng. Hỏi thẳng trong tin nhắn riêng thì bot xem Slack của cả 7 workspace.`;

const helpFor = (chatId) => (isMarketingChat(chatId) ? HELP + MARKETING_HELP : HELP);

function html(status, body) {
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>USofa Hub bot</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:560px;margin:32px auto;padding:0 16px">${body}</body>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } }
  );
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export async function GET(request) {
  if (!findBotToken()) {
    return html(
      200,
      `<h2>Chưa có token bot Telegram</h2><p>Dán token từ @BotFather vào biến môi trường <b>TELEGRAM_BOT_TOKEN</b> trên Vercel, bấm Redeploy, rồi mở lại trang này.</p>`
    );
  }
  try {
    const me = await getMe();
    const base = productionBase(request);
    const hook = await ensureWebhook(base);
    const cfg = telegramConfig();
    return html(
      200,
      `<h2>Bot @${esc(me.username)} đã kết nối ✅</h2>
<p>Telegram gửi tin tới: ${esc(hook.url)}</p>
<p>Nhóm đã bật: ${cfg.chats.length ? esc(cfg.chats.join(", ")) : "chưa có"}</p>
<p>Nhận Marketing report 8:00: ${cfg.marketingChats.length ? esc(cfg.marketingChats.join(", ")) : "chưa có (TELEGRAM_MARKETING_CHAT_ID)"}</p>
<p>Hỏi đáp bằng AI: ${assistantEnabled() ? "đang bật" : "chưa bật (cần ANTHROPIC_API_KEY)"}</p>
<p>Bước tiếp theo: thêm @${esc(me.username)} vào nhóm Telegram, gõ <b>/id</b> trong nhóm, rồi gửi mã nhóm cho Claude.</p>`
    );
  } catch (e) {
    return html(500, `<h2>Lỗi</h2><p>${esc(e?.message || e)}</p>`);
  }
}

function secretOk(request) {
  const got = Buffer.from(request.headers.get("x-telegram-bot-api-secret-token") || "");
  const want = Buffer.from(webhookSecret());
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function POST(request) {
  if (!findBotToken() || !secretOk(request)) return new Response("unauthorized", { status: 401 });
  let update;
  try {
    update = await request.json();
  } catch {
    return new Response("ok");
  }
  waitUntil(
    handleUpdate(update).catch((e) => {
      console.error("telegram update failed", e);
    })
  );
  return new Response("ok");
}

function parseCommand(text) {
  const m = String(text).match(/^\/([A-Za-z0-9_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/);
  if (!m) return null;
  return { cmd: m[1].toLowerCase(), target: m[2] || null, args: (m[3] || "").trim() };
}

export async function handleUpdate(update) {
  const msg = update.message;
  if (!msg || !msg.chat) return;
  const text = (msg.text || msg.caption || "").trim();
  if (!text) return;
  const chatId = String(msg.chat.id);
  const isPrivate = msg.chat.type === "private";
  const me = await getMe();
  const command = parseCommand(text);
  if (command?.target && command.target.toLowerCase() !== String(me.username).toLowerCase()) return;

  const allowed = isAllowedChat(chatId);
  if (!allowed) {
    if (command && ["id", "start", "help"].includes(command.cmd)) {
      await sendText(
        chatId,
        `Mã của cuộc trò chuyện này: ${chatId}\nBot chưa được bật ở đây. Gửi mã này cho Claude (kênh usf-hub) để bật.`,
        { replyTo: msg.message_id }
      );
    }
    return;
  }

  try {
    await handleAllowed({ msg, text, chatId, isPrivate, me, command });
  } catch (e) {
    console.error("telegram command failed", e);
    await sendText(chatId, `Lỗi: ${String(e?.message || e).slice(0, 300)}`, { replyTo: msg.message_id }).catch(() => {});
  }
}

async function handleAllowed({ msg, text, chatId, isPrivate, me, command }) {
  const reply = (t) => sendText(chatId, t, { replyTo: msg.message_id });

  if (command) {
    switch (command.cmd) {
      case "start":
      case "help":
        return reply(helpFor(chatId));
      case "id":
        return reply(`Mã của cuộc trò chuyện này: ${chatId} (đã bật).`);
      case "khach":
      case "khách": {
        const yesterday = /qua|hom qua|hôm qua|-1/i.test(command.args);
        await sendTyping(chatId);
        const s = await guestSummary(telegramConfig().qaWorkspace, yesterday ? -1 : 0);
        return reply(formatGuestSummary(s));
      }
      case "report": {
        await sendTyping(chatId, "upload_document");
        const hit = await latestReportFile(telegramConfig().qaWorkspace);
        if (!hit) return reply("Chưa thấy Hub report PDF nào trong 7 ngày qua ở #report-daily-task.");
        const file = await downloadSlackFile(hit.ws, hit.file);
        return sendDocument(chatId, file, hit.file.title || hit.file.name);
      }
      case "slack": {
        const base = productionBase();
        return reply(
          `Địa chỉ dán vào Slack (app Daily Report của usf-hub → Event Subscriptions → Request URL):\n${base}/api/slack-events?key=${slackEventsKey()}\nĐịa chỉ này có khoá riêng, đừng gửi ra ngoài nhóm.`
        );
      }
      case "marketing": {
        if (!isMarketingChat(chatId)) return reply("Marketing report chưa được bật ở đây.");
        await sendTyping(chatId, "upload_document");
        await sendMarketingReport([chatId], { mode: "latest" });
        return;
      }
      case "hoi":
      case "hỏi":
        if (!command.args) return reply("Gõ câu hỏi sau /hoi, ví dụ: /hoi hôm nay bao nhiêu khách");
        return ask(chatId, msg, command.args);
      default:
        return isPrivate ? reply(helpFor(chatId)) : undefined;
    }
  }

  // Plain text: answer in private chats, or in groups when the bot is mentioned or replied to.
  const mention = new RegExp(`@${me.username}\\b`, "i");
  const repliedToBot = msg.reply_to_message?.from?.id === me.id;
  if (isPrivate || repliedToBot || mention.test(text)) {
    const q = text.replace(mention, "").trim();
    const context = repliedToBot ? msg.reply_to_message.text : undefined;
    if (q && isPrivate && isMarketingChat(chatId)) return askAll(chatId, msg, q, context);
    if (q) return ask(chatId, msg, q, context);
  }
}

async function ask(chatId, msg, question, context) {
  const reply = (t) => sendText(chatId, t, { replyTo: msg.message_id });
  if (!assistantEnabled()) {
    return reply(
      "Hỏi đáp tự do chưa được bật (cần khoá Anthropic API trên Vercel).\nHiện bot trả lời được: /khach (khách hôm nay), /khach qua, /report."
    );
  }
  await sendTyping(chatId);
  const typing = setInterval(() => sendTyping(chatId), 4500);
  try {
    const answer = await answerQuestion(question, { workspace: telegramConfig().qaWorkspace, context });
    return await reply(answer);
  } catch (e) {
    console.error("assistant failed", e);
    return reply(`Mình gặp lỗi khi trả lời: ${String(e?.message || e).slice(0, 200)}`);
  } finally {
    clearInterval(typing);
  }
}

// Private chat of a Marketing chat: questions across every Slack workspace (read only).
async function askAll(chatId, msg, question, context) {
  const reply = (t) => sendText(chatId, t, { replyTo: msg.message_id });
  if (!assistantEnabled()) {
    return reply("Hỏi đáp tự do chưa được bật (cần khoá Anthropic API trên Vercel).\nHiện bot gửi được: /marketing (Marketing report mới nhất).");
  }
  await sendTyping(chatId);
  const typing = setInterval(() => sendTyping(chatId), 4500);
  try {
    return await reply(await answerAll(question, { context }));
  } catch (e) {
    console.error("assistant-all failed", e);
    return reply(`Mình gặp lỗi khi trả lời: ${String(e?.message || e).slice(0, 200)}`);
  } finally {
    clearInterval(typing);
  }
}
