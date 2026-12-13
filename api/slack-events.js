// Slack Events endpoint for every workspace: new messages in a team's
// "forward" channels, and new posts in its "reports" channels, are sent to
// that team's Telegram group(s) (config/telegram.json, lib/teams.js).
// Reports also go to the admin group unless admin.receive_reports is false.
//
// The Request URL carries a key (?key=...) that the bot gives out with /slack.
// Each message is also read back from Slack with the bot token before it is
// forwarded, so a forged event can't put text into the Telegram group.

import { createHmac, timingSafeEqual } from "node:crypto";
import { waitUntil } from "@vercel/functions";
import { getWorkspaces, channelInfo, fetchMessage, authorOf, cleanText, fileInfo } from "../lib/slack.js";
import { findBotToken, slackEventsKey, sendText, sendPhoto, sendDocument } from "../lib/telegram.js";
import { routeMessage } from "../lib/teams.js";
import { downloadSlackFile } from "../lib/hub.js";

const FORWARD_SUBTYPES = new Set([undefined, "file_share", "thread_broadcast"]);
const MAX_AGE_SEC = 15 * 60;
const MAX_TG_FILE = 20_000_000;

function eq(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

function signingSecrets(env = process.env) {
  return Object.entries(env)
    .filter(([k, v]) => /SIGNING_SECRET/i.test(k) && typeof v === "string" && v.trim())
    .flatMap(([, v]) => v.split(/[,\s]+/).filter(Boolean));
}

function authorized(request, raw) {
  const url = new URL(request.url);
  const key = url.searchParams.get("key");
  if (key && findBotToken() && eq(key, slackEventsKey())) return true;
  const sig = request.headers.get("x-slack-signature");
  const ts = request.headers.get("x-slack-request-timestamp");
  if (!sig || !ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  return signingSecrets().some((secret) => eq(sig, `v0=${createHmac("sha256", secret).update(`v0:${ts}:${raw}`).digest("hex")}`));
}

export async function POST(request) {
  const raw = await request.text();
  if (!authorized(request, raw)) return new Response("unauthorized", { status: 401 });
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response("bad request", { status: 400 });
  }
  if (body.type === "url_verification") {
    return new Response(JSON.stringify({ challenge: body.challenge }), { headers: { "content-type": "application/json" } });
  }
  // Slack retries when we were slow; the first delivery already forwarded it.
  if (request.headers.get("x-slack-retry-num")) return new Response("ok");
  if (body.type === "event_callback" && body.event) {
    waitUntil(
      forwardEvent(body).catch((e) => {
        console.error("slack forward failed", e);
      })
    );
  }
  return new Response("ok");
}

export async function GET() {
  return new Response("USofa Slack → Telegram: ok");
}

export async function forwardEvent(body) {
  const ev = body.event;
  if (ev.type !== "message" || !FORWARD_SUBTYPES.has(ev.subtype) || ev.bot_id) return { skipped: "type" };
  if (Date.now() / 1000 - Number(ev.ts) > MAX_AGE_SEC) return { skipped: "old" };

  const ws = (await getWorkspaces()).find((w) => w.teamId === (body.team_id || ev.team));
  if (!ws) return { skipped: "workspace" };
  const ch = await channelInfo(ws, ev.channel);
  const route = routeMessage(ws.name, ch?.name);
  if (!route) return { skipped: "channel" };
  if (!route.chats.length) return { skipped: "no chat" };

  // Read the message back from Slack: forward only what Slack itself has.
  const m = await fetchMessage(ws, ev.channel, ev.ts, ev.thread_ts);
  if (!m || m.bot_id) return { skipped: "not found" };

  const who = await authorOf(ws, m);
  const text = (await cleanText(ws, m.text || "")).trim();
  const inThread = m.thread_ts && m.thread_ts !== m.ts;
  const icon = route.kind === "report" ? "📊" : "💬";
  const head = `${icon} ${ws.name} #${ch.name} · ${who}${inThread ? " (trả lời trong thread)" : ""}`;

  // Download each file once, then send to every chat of the route.
  const files = [];
  for (const f0 of m.files || []) {
    const f = f0.url_private || f0.url_private_download ? f0 : await fileInfo(ws, f0.id);
    const name = f.title || f.name;
    if (f.size && f.size > MAX_TG_FILE) {
      files.push({ name, tooBig: true });
      continue;
    }
    files.push({ name, file: await downloadSlackFile(ws, f), image: (f.mimetype || "").startsWith("image/") });
  }

  const sentTo = [];
  for (const chat of route.chats) {
    try {
      if (text) await sendText(chat, `${head}\n${text}`);
      for (const f of files) {
        const caption = text ? f.name : `${head}\n${f.name}`;
        if (f.tooBig) await sendText(chat, `${caption} (tệp quá lớn để gửi qua Telegram)`);
        else if (f.image && f.file.buf.length < 10_000_000) await sendPhoto(chat, f.file, caption);
        else await sendDocument(chat, f.file, caption);
      }
      sentTo.push(chat);
    } catch (e) {
      console.error("telegram send failed", chat, e?.message || e);
    }
  }
  return { forwarded: true, kind: route.kind, channel: ch.name, chats: sentTo };
}
