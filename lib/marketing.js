// Finds the daily Marketing report PDFs in Slack and sends them to Telegram,
// with a short large-print summary written by Claude as a normal Telegram
// message (phone font size, no zooming).
//
//   REPORT_WORKSPACE   default usf-marketing
//   REPORT_CHANNEL     default C0CGJQH2NG0 (#report-daily, private; the bot is a member)
//   REPORT_NAME        text the PDF name must contain, default "Marketing report"

import { findWorkspace, slackApi, downloadPrivate } from "./slack.js";
import { sendText, sendDocument } from "./telegram.js";
import { hasClaude, ask, textOf } from "./claude-call.js";

const TZ = process.env.USF_TIMEZONE || "Asia/Ho_Chi_Minh";

function cfg() {
  return {
    workspace: process.env.REPORT_WORKSPACE || "usf-marketing",
    channel: process.env.REPORT_CHANNEL || "C0CGJQH2NG0",
    name: (process.env.REPORT_NAME || "Marketing report").toLowerCase(),
  };
}

// "2026.12.13" for a Date in the company time zone.
export function localDay(date = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(date)
      .map((x) => [x.type, x.value])
  );
  return `${p.year}.${p.month}.${p.day}`;
}

function shortDay(day) {
  const [, m, d] = day.split(".");
  return `${d}/${m}`;
}

function isReportPdf(f, name) {
  const fname = String(f.name || f.title || "").toLowerCase();
  const pdf = f.mimetype === "application/pdf" || fname.endsWith(".pdf");
  return pdf && fname.includes(name);
}

// Newest report in the last `days` days: { day, files: [main, mobile, ...] } or null.
export async function findReport({ days = 7, onlyDay = null } = {}) {
  const c = cfg();
  const ws = await findWorkspace(c.workspace);
  const oldest = (Date.now() / 1000 - days * 86400).toFixed(6);
  const groups = new Map();
  let cursor;
  do {
    const d = await slackApi(ws.token, "conversations.history", { channel: c.channel, oldest, limit: 200, cursor });
    if (!d.ok) throw new Error(`Không đọc được kênh report (${d.error}). Bot cần được mời vào kênh đó.`);
    for (const m of d.messages || []) {
      for (const f of m.files || []) {
        if (!isReportPdf(f, c.name)) continue;
        const day = String(f.name || f.title).match(/(\d{4}\.\d{2}\.\d{2})/)?.[1] || localDay(new Date(Number(m.ts) * 1000));
        if (onlyDay && day !== onlyDay) continue;
        if (!groups.has(day)) groups.set(day, []);
        const list = groups.get(day);
        if (!list.some((x) => x.id === f.id)) list.push(f);
      }
    }
    cursor = d.has_more ? d.response_metadata?.next_cursor : null;
  } while (cursor);
  if (!groups.size) return null;
  const day = [...groups.keys()].sort().pop();
  // Main PDF first, then the mobile one.
  const files = groups.get(day).sort((a, b) => /mobile/i.test(a.name) - /mobile/i.test(b.name));
  return { ws, day, files };
}

async function download(ws, f) {
  const url = f.url_private_download || f.url_private;
  const { buf } = await downloadPrivate(ws, url);
  return buf;
}

const SUMMARY_PROMPT = `Bạn tóm tắt báo cáo nội bộ của công ty cho người chủ đọc trên điện thoại, trong Telegram.
Viết tiếng Việt, chữ thường (không Markdown, không dấu *, #, |, không bảng).
Mỗi ý một dòng ngắn. Mở đầu bằng 1-2 dòng nói điều quan trọng nhất.
Sau đó: các con số chính, việc quá hạn hoặc cần người chủ chú ý, rồi tình hình từng brand mỗi brand 1-2 dòng.
Chỉ dùng thông tin có trong file PDF, không đoán thêm. Tối đa khoảng 1800 ký tự.`;

async function summarize(pdf, day) {
  const msg = await ask({
    max_tokens: 8000,
    output_config: { effort: "medium" },
    system: SUMMARY_PROMPT,
    messages: [
      {
        role: "user",
        content: [
          { type: "document", source: { type: "base64", media_type: "application/pdf", data: pdf.toString("base64") } },
          { type: "text", text: `Đây là Marketing report ngày ${shortDay(day)}. Tóm tắt giúp tôi.` },
        ],
      },
    ],
  });
  if (msg.stop_reason === "refusal") return null;
  return textOf(msg) || null;
}

// Sends the report to every chat in chatIds. mode "today" waits for today's
// report (up to waitMs); mode "latest" sends the newest one from the last week.
export async function sendReport(chatIds, { mode = "latest", waitMs = 0 } = {}) {
  if (!chatIds.length) return "Không có chat nào để gửi (thiếu TELEGRAM_MARKETING_CHAT_ID).";
  const today = localDay();
  const deadline = Date.now() + waitMs;
  let report = null;
  for (;;) {
    report = await findReport(mode === "today" ? { days: 2, onlyDay: today } : { days: 7 });
    if (report || Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, 30_000));
  }

  if (!report) {
    const note =
      mode === "today"
        ? `Hôm nay ${shortDay(today)} chưa thấy Marketing report trong kênh #report-daily.`
        : "Không thấy Marketing report nào trong 7 ngày qua.";
    for (const id of chatIds) await sendText(id, note);
    return note;
  }

  const pdfs = [];
  for (const f of report.files) pdfs.push({ f, buf: await download(report.ws, f) });

  let summary = null;
  if (hasClaude()) {
    try {
      summary = await summarize(pdfs[0].buf, report.day);
    } catch (e) {
      console.error("summary failed", e);
    }
  }
  const head = `Marketing report ${shortDay(report.day)}`;
  const text = summary ? `${head}\n\n${summary}` : `${head}\nFile PDF ở dưới.`;

  for (const id of chatIds) {
    await sendText(id, text);
    for (const { f, buf } of pdfs) await sendDocument(id, { buf, filename: f.name || `${report.day} Marketing report.pdf`, mime: "application/pdf" });
  }
  return `Đã gửi ${head} (${pdfs.length} file${summary ? ", có tóm tắt" : ""}) tới ${chatIds.length} chat.`;
}
