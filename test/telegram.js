// Local test for the Telegram bot: mocks Slack, Telegram and the Claude API.
import assert from "node:assert/strict";

process.env.TELEGRAM_BOT_TOKEN = "123:TEST";
process.env.TELEGRAM_ALLOWED_IDS = "111, 222";
process.env.ANTHROPIC_API_KEY = "test-key";
process.env.ANTHROPIC_MODEL = "test-model";
process.env.SLACK_TOKEN_MKT = "xoxb-9-mkt";
process.env.VERCEL_PROJECT_PRODUCTION_URL = "usf-slack-mcp.vercel.app";

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date()).replaceAll("-", ".");
const now = Math.floor(Date.now() / 1000);
let reportFiles = [
  { id: "F1", name: `${today} Marketing report - mobile.pdf`, mimetype: "application/pdf", url_private_download: "https://files.slack.com/F1" },
  { id: "F2", name: `${today} Marketing report.pdf`, mimetype: "application/pdf", url_private_download: "https://files.slack.com/F2" },
];

const tgCalls = [];
const claudeCalls = [];
let claudeScript = [];

globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  const ok = (body) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  if (url.startsWith("https://api.telegram.org/")) {
    const method = url.split("/").pop();
    const body = opts.body instanceof FormData ? Object.fromEntries(opts.body.entries()) : JSON.parse(opts.body || "{}");
    tgCalls.push({ method, body });
    if (method === "getMe") return ok({ ok: true, result: { username: "usf_test_bot" } });
    return ok({ ok: true, result: true });
  }
  if (url.startsWith("https://files.slack.com/")) return new Response(Buffer.from("%PDF-1.4 test"), { headers: { "content-type": "application/pdf" } });
  if (url.startsWith("https://slack.com/api/")) {
    const method = url.split("/api/")[1];
    switch (method) {
      case "auth.test":
        return ok({ ok: true, team: "usf-marketing", team_id: "TM", url: "https://usf-marketing.slack.com/", user_id: "UBOT" });
      case "conversations.history":
        return ok({ ok: true, messages: [{ ts: `${now - 600}.000100`, user: "U1", text: "", files: reportFiles }, { ts: `${now - 700}.0001`, user: "U1", text: "hi" }] });
      case "conversations.list":
        return ok({ ok: true, channels: [{ id: "C1", name: "00-general", is_member: true }] });
      case "users.list":
        return ok({ ok: true, members: [{ id: "U1", profile: { display_name: "Nghĩa" } }] });
      default:
        return ok({ ok: true });
    }
  }
  if (url.startsWith("https://api.anthropic.com/")) {
    const body = JSON.parse(opts.body);
    claudeCalls.push({ url, body, headers: opts.headers });
    const next = claudeScript.shift();
    assert.ok(next, "unexpected Claude call");
    return new Response(JSON.stringify({ id: "msg", type: "message", role: "assistant", model: body.model, usage: { input_tokens: 1, output_tokens: 1 }, ...next }), {
      headers: { "content-type": "application/json" },
    });
  }
  throw new Error(`unmocked fetch ${url}`);
};

const { webhookSecret, splitText } = await import("../lib/telegram.js");
const { GET, POST } = await import("../api/telegram.js");
const { sendReport } = await import("../lib/report.js");

const secret = webhookSecret("123:TEST");
const post = (update, s = secret) =>
  POST(new Request("https://x/api/telegram", { method: "POST", headers: { "x-telegram-bot-api-secret-token": s }, body: JSON.stringify(update) }));
const waitFor = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timeout");
};
const sent = (chat) => tgCalls.filter((c) => c.method === "sendMessage" && String(c.body.chat_id) === String(chat));

// 1. GET sets the webhook with the secret
let res = await GET(new Request("https://usf-slack-mcp.vercel.app/api/telegram"));
let body = await res.json();
assert.equal(body.bot, "@usf_test_bot");
assert.equal(body.allowed_ids, 2);
const hook = tgCalls.find((c) => c.method === "setWebhook");
assert.equal(hook.body.url, "https://usf-slack-mcp.vercel.app/api/telegram");
assert.equal(hook.body.secret_token, secret);
assert.ok(!JSON.stringify(body).includes("123:TEST"), "token must not be shown");
console.log("ok GET setup");

// 2. wrong secret
res = await post({ message: { text: "hi" } }, "wrong");
assert.equal(res.status, 401);
console.log("ok secret check");

// 3. stranger gets only their id, no Claude call
await post({ message: { message_id: 1, text: "Hôm nay có gì?", from: { id: 999 }, chat: { id: 999, type: "private" } } });
await waitFor(() => sent(999).length === 1);
assert.match(sent(999)[0].body.text, /999/);
assert.equal(claudeCalls.length, 0);
console.log("ok stranger");

// 4. group: only /id, no answers
await post({ message: { message_id: 2, text: "team sale sao rồi", from: { id: 111 }, chat: { id: -500, type: "group" } } });
await new Promise((r) => setTimeout(r, 100));
assert.equal(sent(-500).length, 0);
console.log("ok group ignored");

// 5. allowed user question -> tool call -> answer
claudeScript = [
  { stop_reason: "tool_use", content: [{ type: "tool_use", id: "tu1", name: "read_recent", input: { hours: 24, workspace: "usf-marketing" } }] },
  { stop_reason: "end_turn", content: [{ type: "text", text: "Hôm qua kênh #00-general có 1 tin của Nghĩa." }] },
];
await post({ message: { message_id: 3, text: "Hôm qua marketing có gì?", from: { id: 111 }, chat: { id: 111, type: "private" } } });
await waitFor(() => sent(111).length === 1);
assert.equal(sent(111)[0].body.text, "Hôm qua kênh #00-general có 1 tin của Nghĩa.");
assert.equal(claudeCalls.length, 2);
const first = claudeCalls[0].body;
assert.equal(first.model, "test-model");
assert.equal(first.fallbacks, "default");
assert.ok(first.tools.some((t) => t.name === "read_recent"));
assert.ok(!first.tools.some((t) => t.name === "post_message"), "bot must not post to Slack");
const toolResult = claudeCalls[1].body.messages[2].content[0];
assert.equal(toolResult.type, "tool_result");
assert.match(toolResult.content[0].text, /usf-marketing/);
console.log("ok question with tools");

// 6. /report -> summary + both PDFs, main PDF first and given to Claude
claudeCalls.length = 0;
tgCalls.length = 0;
claudeScript = [{ stop_reason: "end_turn", content: [{ type: "text", text: "17 việc tuần này, 1 việc quá hạn." }] }];
await post({ message: { message_id: 4, text: "/report", from: { id: 222 }, chat: { id: 222, type: "private" } } });
await waitFor(() => tgCalls.filter((c) => c.method === "sendDocument").length === 2);
assert.match(sent(222)[0].body.text, /^Marketing report \d\d\/\d\d\n\n17 việc/);
const docs = tgCalls.filter((c) => c.method === "sendDocument");
assert.equal(docs[0].body.document.name, `${today} Marketing report.pdf`);
assert.equal(claudeCalls[0].body.messages[0].content[0].type, "document");
console.log("ok /report");

// 7. morning job when today's report is missing -> short note
reportFiles = [];
tgCalls.length = 0;
const r = await sendReport(["111"], { mode: "today" });
assert.match(r, /chưa thấy/);
assert.match(sent(111)[0].body.text, /chưa thấy Marketing report/);
console.log("ok missing report note");

// 8. long text is split under Telegram's limit
const parts = splitText("dòng\n".repeat(3000));
assert.ok(parts.length > 1 && parts.every((p) => p.length <= 4000));
console.log("ok split");

console.log("\nAll telegram tests passed.");
