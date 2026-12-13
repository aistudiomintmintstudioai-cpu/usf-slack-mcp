// Local test for the Marketing report and all-workspace Q&A in the Telegram bot.
// Mocks Slack, Telegram and the Claude API.
import assert from "node:assert/strict";

const BOT = "123456789:AAEhBOweik6ad9r_QXMENQjcrGbqCr4K-ra";
process.env.TELEGRAM_BOT_TOKEN = BOT;
process.env.TELEGRAM_CHAT_ID = "-1001";
process.env.TELEGRAM_MARKETING_CHAT_ID = "555";
process.env.TELEGRAM_TEAM_CHATS = "hub=-1003";
process.env.ANTHROPIC_API_KEY = "test-key";
process.env.SLACK_TOKENS_JSON = JSON.stringify({ mkt: "xoxb-9-mkt" });
process.env.VERCEL_PROJECT_PRODUCTION_URL = "usf-slack-mcp.vercel.app";

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date()).replaceAll("-", ".");
const nowS = Math.floor(Date.now() / 1000);
let reportFiles = [
  { id: "F1", name: `${today} Marketing report - mobile.pdf`, mimetype: "application/pdf", url_private_download: "https://files.slack.com/F1" },
  { id: "F2", name: `${today} Marketing report.pdf`, mimetype: "application/pdf", url_private_download: "https://files.slack.com/F2" },
];

const tg = [];
const claude = [];
let script = [];
globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  const ok = (body) => new Response(JSON.stringify({ ok: true, ...body }), { headers: { "content-type": "application/json" } });
  if (url.startsWith("https://api.telegram.org/")) {
    const method = url.split("/").pop();
    let params = {};
    if (opts.body instanceof FormData) {
      for (const [k, v] of opts.body.entries()) params[k] = typeof v === "string" ? v : `<file ${v.name}>`;
    } else if (opts.body) params = JSON.parse(opts.body);
    tg.push({ method, params });
    if (method === "getMe") return ok({ result: { id: 999, username: "UsofaHubBot" } });
    return ok({ result: { message_id: tg.length } });
  }
  if (url.startsWith("https://api.anthropic.com/")) {
    const body = JSON.parse(opts.body);
    claude.push(body);
    const next = script.shift();
    assert.ok(next, "unexpected Claude call");
    return new Response(
      JSON.stringify({ id: "m", type: "message", role: "assistant", model: body.model, usage: { input_tokens: 1, output_tokens: 1 }, ...next }),
      { headers: { "content-type": "application/json" } }
    );
  }
  if (url.startsWith("https://files.slack.com/")) return new Response(Buffer.from("%PDF-1.4 test"), { headers: { "content-type": "application/pdf" } });
  const method = url.split("/api/")[1];
  switch (method) {
    case "auth.test":
      return ok({ team: "usf-marketing", team_id: "TM", url: "https://usf-marketing.slack.com/", user_id: "UBOT" });
    case "conversations.history":
      return ok({ messages: [{ ts: `${nowS - 600}.000100`, user: "U1", text: "", files: reportFiles }] });
    case "conversations.list":
      return ok({ channels: [{ id: "C1", name: "00-general", is_member: true }] });
    case "users.list":
      return ok({ members: [{ id: "U1", profile: { display_name: "Nghĩa" } }] });
    default:
      return ok({});
  }
};

const telegram = await import("../api/telegram.js");
const { sendReport } = await import("../lib/marketing.js");
const { telegramConfig, isAllowedChat } = await import("../lib/telegram.js");
let n = 0;
const update = (text, chatId = 555, type = "private") => ({ message: { message_id: ++n, chat: { id: chatId, type }, from: { id: 1 }, text } });
const sent = (method) => tg.filter((c) => c.method === method);

// Config: Marketing chat is allowed (as the Marketing team), the admin group gets the report too.
assert.deepEqual(telegramConfig().marketingChats, ["555", "-1001"]);
assert.ok(isAllowedChat("555") && isAllowedChat("-1001") && isAllowedChat("-1003") && !isAllowedChat("777"));
console.log("ok config");

// /marketing in the Marketing chat: summary text, then the main PDF before the mobile one.
script = [{ content: [{ type: "text", text: "Tuần này ổn." }], stop_reason: "end_turn" }];
tg.length = 0;
await telegram.handleUpdate(update("/marketing"));
const day = today.split(".");
assert.match(sent("sendMessage")[0].params.text, new RegExp(`^Marketing report ${day[2]}/${day[1]}\\n\\nTuần này ổn\\.`));
assert.deepEqual(sent("sendDocument").map((c) => c.params.document), [`<file ${today} Marketing report.pdf>`, `<file ${today} Marketing report - mobile.pdf>`]);
assert.equal(claude[0].messages[0].content[0].type, "document");
console.log("ok /marketing");

// /marketing in the Hub team's group is refused (Hub can't see Marketing).
tg.length = 0;
await telegram.handleUpdate(update("/marketing", -1003, "supergroup"));
assert.match(sent("sendMessage")[0].params.text, /không xem được report của "marketing"/);
assert.equal(sent("sendDocument").length, 0);
console.log("ok /marketing outside Marketing chat");

// Private question in the Marketing chat: read-only tools over usf-marketing only.
claude.length = 0;
script = [
  { content: [{ type: "tool_use", id: "t1", name: "list_channels", input: {} }], stop_reason: "tool_use" },
  { content: [{ type: "text", text: "Có 1 kênh." }], stop_reason: "end_turn" },
];
tg.length = 0;
await telegram.handleUpdate(update("có mấy kênh?"));
const names = claude[0].tools.map((t) => t.name);
assert.ok(names.includes("search_messages") && !names.includes("post_message") && !names.some((x) => x.startsWith("telegram_")));
assert.deepEqual(claude[0].tools[0].input_schema.properties.workspace.enum, ["usf-marketing"]);
assert.equal(claude[1].messages.at(-1).content[0].type, "tool_result");
assert.equal(sent("sendMessage").at(-1).params.text, "Có 1 kênh.");
console.log("ok team-limited question");

// Help in the Marketing chat lists /marketing.
tg.length = 0;
await telegram.handleUpdate(update("/help"));
assert.match(sent("sendMessage")[0].params.text, /\/marketing/);
console.log("ok help");

// Morning run with no report today sends a short note.
reportFiles = [];
tg.length = 0;
const result = await sendReport(["555"], { mode: "today" });
assert.match(result, /chưa thấy Marketing report/);
assert.equal(sent("sendMessage")[0].params.chat_id, "555");
console.log("ok missing report note");

// Schedule handler module loads.
await import("../api/telegram-report.js");
console.log("ok schedule module");
console.log("marketing tests passed");
