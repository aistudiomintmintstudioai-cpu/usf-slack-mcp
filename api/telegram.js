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
  getMe,
  sendText,
  sendDocument,
  sendTyping,
  productionBase,
  ensureWebhook,
} from "../lib/telegram.js";
import { guestSummary, formatGuestSummary, latestTeamReport, downloadSlackFile } from "../lib/hub.js";
import { assistantEnabled, answerQuestion } from "../lib/assistant.js";
import { accessFor, canRead, norm } from "../lib/teams.js";
import { sendReport as sendMarketingReport } from "../lib/marketing.js";

function helpText(access) {
  const hub = canRead(access, "usf-hub");
  return [
    `Bot USofa · nhóm này: ${access.label}`,
    "/report – report mới nhất của team" + (access.admin ? " (/report hub, /report sale… để chọn team)" : ""),
    ...(hub ? ["/khach – khách tới Hub hôm nay (/khach qua: hôm qua)"] : []),
    ...(canRead(access, "usf-marketing") ? ["/marketing – Marketing report mới nhất (tóm tắt chữ lớn và PDF), tự gửi lúc 8:00 mỗi sáng"] : []),
    "/hoi <câu hỏi> – hỏi về Slack của team, ví dụ: /hoi tuần này có việc gì chưa xong",
    "/quyen – nhóm này xem được những gì",
    "/id – mã của nhóm này",
    "Trong tin nhắn riêng với bot thì cứ hỏi thẳng, không cần /hoi.",
  ].join("\n");
}

function scopeText(access) {
  if (access.admin) return "Nhóm quản trị: xem được mọi workspace Slack và nhận report của mọi team.";
  return access.teams
    .map(
      (t) =>
        `${t.name}: workspace ${t.workspaces.join(", ")}` +
        `\n- Chuyển tin mới: ${t.forward.map((c) => "#" + c).join(", ") || "không"}` +
        `\n- Report: ${t.reports.map((c) => "#" + c).join(", ") || "không"}`
    )
    .join("\n");
}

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
<p>Nhóm quản trị: ${cfg.adminChats.length ? esc(cfg.adminChats.join(", ")) : "chưa có"}</p>
<p>Nhóm theo team: ${esc(cfg.teams.map((t) => `${t.name}: ${t.chats.join(", ") || "chưa có"}`).join(" · "))}</p>
<p>Nhận Marketing report 8:00: ${cfg.marketingChats.length ? esc(cfg.marketingChats.join(", ")) : "chưa có"}</p>
<p>Hỏi đáp bằng AI: ${assistantEnabled() ? "đang bật" : "chưa bật (cần ANTHROPIC_API_KEY)"}</p>
<p>Bước tiếp theo: thêm @${esc(me.username)} vào nhóm Telegram của từng team, gõ <b>/id</b> trong mỗi nhóm, rồi gửi các mã nhóm cho Claude kèm tên team.</p>`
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

  const access = accessFor(chatId, { userId: msg.from?.id, isPrivate });
  if (!access) {
    if (command && ["id", "start", "help"].includes(command.cmd)) {
      const who = isPrivate ? `\nID Telegram của bạn: ${msg.from?.id}` : "";
      await sendText(
        chatId,
        `Mã của cuộc trò chuyện này: ${chatId}${who}\nBot chưa được bật ở đây. Gửi mã này cho Claude kèm tên team để bật.`,
        { replyTo: msg.message_id }
      );
    }
    return;
  }

  try {
    await handleAllowed({ msg, text, chatId, isPrivate, me, command, access });
  } catch (e) {
    console.error("telegram command failed", e);
    await sendText(chatId, `Lỗi: ${String(e?.message || e).slice(0, 300)}`, { replyTo: msg.message_id }).catch(() => {});
  }
}

async function handleAllowed({ msg, text, chatId, isPrivate, me, command, access }) {
  const reply = (t) => sendText(chatId, t, { replyTo: msg.message_id });

  if (command) {
    switch (command.cmd) {
      case "start":
      case "help":
        return reply(helpText(access));
      case "id":
        return reply(`Mã của cuộc trò chuyện này: ${chatId} (đã bật: ${access.label}).`);
      case "quyen":
      case "quyền":
        return reply(scopeText(access));
      case "khach":
      case "khách": {
        if (!canRead(access, "usf-hub")) return reply("Nhóm này không có quyền xem số liệu Hub.");
        const yesterday = /qua|hom qua|hôm qua|-1/i.test(command.args);
        await sendTyping(chatId);
        const s = await guestSummary("usf-hub", yesterday ? -1 : 0);
        return reply(formatGuestSummary(s));
      }
      case "report":
        return sendReports(chatId, access, command.args, reply);
      case "marketing":
        return sendReports(chatId, access, "marketing", reply);
      case "slack": {
        if (!access.admin) return reply("Lệnh này chỉ dùng trong nhóm quản trị.");
        const base = productionBase();
        return reply(
          `Địa chỉ dán vào Slack (app Slack của từng workspace → Event Subscriptions → Request URL, cùng một địa chỉ cho cả 7 workspace):\n${base}/api/slack-events?key=${slackEventsKey()}\nĐịa chỉ này có khoá riêng, đừng gửi ra ngoài nhóm.`
        );
      }
      case "hoi":
      case "hỏi":
        if (!command.args) return reply("Gõ câu hỏi sau /hoi, ví dụ: /hoi hôm nay bao nhiêu khách");
        return ask(chatId, msg, command.args, undefined, access);
      default:
        return isPrivate ? reply(helpText(access)) : undefined;
    }
  }

  // Plain text: answer in private chats, or in groups when the bot is mentioned or replied to.
  const mention = new RegExp(`@${me.username}\\b`, "i");
  const repliedToBot = msg.reply_to_message?.from?.id === me.id;
  if (isPrivate || repliedToBot || mention.test(text)) {
    const q = text.replace(mention, "").trim();
    if (q) return ask(chatId, msg, q, repliedToBot ? msg.reply_to_message.text : undefined, access);
  }
}

async function sendReports(chatId, access, args, reply) {
  let teams = access.teams;
  if (args) {
    const want = norm(args);
    const pick = teams.filter((t) => norm(t.key) === want || norm(t.name) === want);
    if (!pick.length) return reply(`Nhóm này không xem được report của "${args}". Gõ /quyen để xem phạm vi.`);
    teams = pick;
  }
  const hasMorningReport = (t) => t.key === "marketing";
  teams = teams.filter((t) => t.reports.length || hasMorningReport(t));
  if (!teams.length) return reply("Team của nhóm này chưa có kênh report nào được gán.");
  await sendTyping(chatId, "upload_document");
  const missing = [];
  for (const t of teams) {
    try {
      if (hasMorningReport(t)) {
        await sendMarketingReport([chatId], { mode: "latest" });
        continue;
      }
      const hit = await latestTeamReport(t);
      if (!hit) {
        missing.push(t.name);
        continue;
      }
      for (const f of hit.files) {
        const file = await downloadSlackFile(hit.ws, f);
        await sendDocument(chatId, file, `📊 ${t.name} · ${hit.ws.name} #${hit.channel} · ${f.title || f.name}`);
      }
    } catch (e) {
      console.error("report failed", t.key, e?.message || e);
      missing.push(t.name);
    }
  }
  if (missing.length) await reply(`Chưa thấy report mới trong 7 ngày qua: ${missing.join(", ")}.`);
}

async function ask(chatId, msg, question, context, access) {
  const reply = (t) => sendText(chatId, t, { replyTo: msg.message_id });
  if (!assistantEnabled()) {
    return reply(
      "Hỏi đáp tự do chưa được bật (cần khoá Anthropic API trên Vercel).\nHiện bot trả lời được: /report" + (canRead(access, "usf-hub") ? ", /khach, /khach qua." : ".")
    );
  }
  await sendTyping(chatId);
  const typing = setInterval(() => sendTyping(chatId), 4500);
  try {
    const answer = await answerQuestion(question, { access, context });
    return await reply(answer);
  } catch (e) {
    console.error("assistant failed", e);
    return reply(`Mình gặp lỗi khi trả lời: ${String(e?.message || e).slice(0, 200)}`);
  } finally {
    clearInterval(typing);
  }
}
