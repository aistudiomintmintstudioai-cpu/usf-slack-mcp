// Local test for the Telegram bot: mocks Slack, Telegram and the Claude API.
import assert from "node:assert/strict";
import sharp from "sharp";

const BOT = "123456789:AAEhBOweik6ad9r_QXMENQjcrGbqCr4K-ra";
process.env.MY_TG = BOT; // any env name works
process.env.TELEGRAM_CHAT_ID = "-1001"; // admin group
process.env.TELEGRAM_TEAM_CHATS = "hub=-1003,rnd=-1004";
process.env.SLACK_TOKENS_JSON = JSON.stringify({ hub: "xoxb-1-hub" });
process.env.VERCEL_PROJECT_PRODUCTION_URL = "usf-slack-mcp.vercel.app";
process.env.USF_MCP_KEY = "k";

const nowS = Math.floor(Date.now() / 1000);
const jpeg = await sharp({ create: { width: 400, height: 600, channels: 3, background: "#fff" } }).jpeg().toBuffer();
const pdf = Buffer.from("%PDF-1.4 test");

const tg = [];
let claudeCalls = 0;
let lastClaudeTools = null;
globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  const ok = (body) => new Response(JSON.stringify({ ok: true, ...body }), { headers: { "content-type": "application/json" } });
  if (url.startsWith("https://api.telegram.org/")) {
    const method = url.split("/").pop();
    let params = {};
    if (opts.body instanceof FormData) {
      for (const [k, v] of opts.body.entries()) params[k] = typeof v === "string" ? v : `<file ${v.name} ${v.size}>`;
    } else if (opts.body) params = JSON.parse(opts.body);
    tg.push({ method, params });
    if (method === "getMe") return ok({ result: { id: 999, username: "UsofaHubBot", first_name: "Hub" } });
    if (method === "getWebhookInfo") return ok({ result: { url: "" } });
    return ok({ result: { message_id: tg.length } });
  }
  if (url.startsWith("https://api.anthropic.com/")) {
    claudeCalls++;
    const body = JSON.parse(opts.body);
    assert.equal(body.model, "claude-opus-5-5");
    lastClaudeTools = body.tools;
    const content =
      claudeCalls === 1
        ? [{ type: "tool_use", id: "tu1", name: "read_channel", input: { channel: "khách-member", hours: 24 } }]
        : [{ type: "text", text: "Hôm nay có 2 lượt khách member." }];
    if (claudeCalls === 2) {
      const last = body.messages.at(-1);
      assert.equal(last.content[0].type, "tool_result");
      assert.match(JSON.stringify(last.content[0].content), /Đào/);
    }
    return new Response(
      JSON.stringify({ id: `m${claudeCalls}`, type: "message", role: "assistant", model: body.model, content, stop_reason: claudeCalls === 1 ? "tool_use" : "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }),
      { headers: { "content-type": "application/json" } }
    );
  }
  if (url.startsWith("https://files.slack.com/")) {
    if (url.endsWith(".pdf")) return new Response(pdf, { headers: { "content-type": "application/pdf" } });
    return new Response(jpeg, { headers: { "content-type": "image/jpeg" } });
  }
  const method = url.split("/api/")[1];
  const params = Object.fromEntries(new URLSearchParams(opts.body?.toString() || ""));
  switch (method) {
    case "auth.test":
      return ok({ team: "usf-hub", team_id: "T1", url: "https://hub.slack.com/", user_id: "UBOT" });
    case "users.list":
      return ok({ members: [{ id: "U1", profile: { real_name: "Tu Anh Tran" } }, { id: "U2", profile: { display_name: "m" } }] });
    case "conversations.list":
      return ok({
        channels: [
          { id: "C1", name: "khách-member", is_private: true, is_member: true },
          { id: "C2", name: "00-general", is_private: false, is_member: true },
          { id: "C3", name: "report-daily-task", is_private: true, is_member: true },
          { id: "C4", name: "social", is_private: false, is_member: true },
        ],
      });
    case "conversations.history":
      if (params.channel === "C1")
        return ok({
          messages: [
            { ts: `${nowS - 60}.000200`, user: "U1", text: "hu chị Đào order 1 americano lúc 9:34", files: [{ id: "F1" }] },
            { ts: `${nowS - 30}.000300`, user: "U1", text: "hu 3 khách order 3 trà vải" },
          ],
        });
      if (params.channel === "C3" && params.latest && params.latest === params.oldest)
        return ok({ messages: [{ ts: params.latest, user: "U2", files: [{ id: "FPDF2", name: "2026.12.14 Hub report.pdf", title: "2026.12.14 Hub report.pdf", mimetype: "application/pdf", size: 9, url_private_download: "https://files.slack.com/x/report2.pdf" }] }] });
      if (params.channel === "C3")
        return ok({ messages: [{ ts: `${nowS - 3600}.1`, user: "U2", files: [{ id: "FPDF", name: "2026.12.13 Hub report.pdf", mimetype: "application/pdf", url_private_download: "https://files.slack.com/x/report.pdf" }] }] });
      if (params.channel === "C2")
        return ok({ messages: [{ ts: params.latest, user: "U2", text: "cho anh cold brew <@U1>", files: [{ id: "FIMG", name: "a.jpg", title: "ảnh ly", mimetype: "image/jpeg", size: jpeg.length, url_private: "https://files.slack.com/x/a.jpg" }] }] });
      return ok({ messages: [] });
    case "conversations.replies":
      return ok({ messages: [] });
    case "conversations.info":
      return ok({ channel: { id: params.channel, name: "x" } });
    case "files.info":
      return ok({ file: { id: params.file, name: "IMG.jpg", mimetype: "image/jpeg", size: jpeg.length, url_private_download: "https://files.slack.com/x/img.jpg" } });
    default:
      return new Response(JSON.stringify({ ok: false, error: "unknown_method" }));
  }
};

const { dayStart } = await import("../lib/slack.js");
const { findBotToken, webhookSecret, slackEventsKey } = await import("../lib/telegram.js");
const telegram = await import("../api/telegram.js");
const events = await import("../api/slack-events.js");

// day boundaries in Vietnam time
{
  const s = dayStart(0, new Date("2026-12-13T20:00:00Z")); // 03:00 on 14/12 in VN
  assert.equal(new Date(s * 1000).toISOString(), "2026-12-13T17:00:00.000Z");
  assert.equal(dayStart(-1, new Date("2026-12-13T20:00:00Z")), s - 86400);
}
assert.equal(findBotToken(), BOT);

const update = (text, chatId = -1001, extra = {}) => ({ update_id: 1, message: { message_id: 7, chat: { id: chatId, type: chatId > 0 ? "private" : "supergroup" }, from: { id: 5 }, text, ...extra } });
const lastTg = () => tg.at(-1);

// webhook secret is checked
{
  const bad = await telegram.POST(new Request("https://x/api/telegram", { method: "POST", body: "{}", headers: { "x-telegram-bot-api-secret-token": "nope" } }));
  assert.equal(bad.status, 401);
  const good = await telegram.POST(new Request("https://x/api/telegram", { method: "POST", body: JSON.stringify(update("/help")), headers: { "x-telegram-bot-api-secret-token": webhookSecret() } }));
  assert.equal(good.status, 200);
  await new Promise((r) => setTimeout(r, 50));
  assert.match(lastTg().params.text, /\/khach/);
}

// unknown chat only gets its id
tg.length = 0;
await telegram.handleUpdate(update("/khach", -2002));
assert.equal(tg.filter((c) => c.method === "sendMessage").length, 0);
await telegram.handleUpdate(update("/id@UsofaHubBot", -2002));
assert.match(lastTg().params.text, /-2002/);
await telegram.handleUpdate(update("/id@OtherBot", -2002));
assert.match(lastTg().params.text, /-2002/); // unchanged count check below
const before = tg.length;
await telegram.handleUpdate(update("/id@OtherBot", -2002));
assert.equal(tg.length, before);

// /khach counts guest messages
await telegram.handleUpdate(update("/khach"));
const k = lastTg().params.text;
assert.match(k, /2 lượt ghé · khoảng 4 khách/);
assert.match(k, /Member: 2 lượt · 4 khách/);
console.log(k);

// /report in the admin group sends every team's newest report (only Hub has one here)
tg.length = 0;
await telegram.handleUpdate(update("/report"));
const doc = tg.find((c) => c.method === "sendDocument");
assert.match(doc.params.document, /Hub report\.pdf/);
assert.match(lastTg().params.text, /Chưa thấy report mới trong 7 ngày qua: Marketing, Sale, Design/ /* Marketing workspace has no token in this test */);

// /hoi without key gives a hint, with key asks Claude with tools
await telegram.handleUpdate(update("/hoi hôm nay bao nhiêu khách"));
assert.match(lastTg().params.text, /chưa được bật/);
process.env.ANTHROPIC_API_KEY = "sk-test";
await telegram.handleUpdate(update("@UsofaHubBot hôm nay bao nhiêu khách member?"));
assert.equal(claudeCalls, 2);
assert.equal(lastTg().params.text, "Hôm nay có 2 lượt khách member.");
// group text not aimed at the bot is ignored
const n = tg.length;
await telegram.handleUpdate(update("chào mọi người"));
assert.equal(tg.length, n);

// /slack gives the events URL with key
await telegram.handleUpdate(update("/slack"));
assert.ok(lastTg().params.text.includes(`https://usf-slack-mcp.vercel.app/api/slack-events?key=${slackEventsKey()}`));

// Slack events: key required, challenge answered, #00-general forwarded
{
  const no = await events.POST(new Request("https://x/api/slack-events", { method: "POST", body: JSON.stringify({ type: "url_verification", challenge: "c" }) }));
  assert.equal(no.status, 401);
  const yes = await events.POST(new Request(`https://x/api/slack-events?key=${slackEventsKey()}`, { method: "POST", body: JSON.stringify({ type: "url_verification", challenge: "c" }) }));
  assert.deepEqual(await yes.json(), { challenge: "c" });

  tg.length = 0;
  const ts = `${nowS - 5}.000100`;
  const r = await events.forwardEvent({ type: "event_callback", team_id: "T1", event: { type: "message", channel: "C2", ts, user: "U2", text: "fake text" } });
  assert.deepEqual(r, { forwarded: true, kind: "forward", channel: "00-general", chats: ["-1003"] }); // Hub group only, not admin, not RnD
  const msg = tg.find((c) => c.method === "sendMessage");
  assert.equal(msg.params.chat_id, "-1003");
  assert.equal(msg.params.text, "💬 usf-hub #00-general · m\ncho anh cold brew @Tu Anh Tran"); // text read back from Slack, not from the event
  assert.equal(tg.at(-1).method, "sendPhoto");

  const skip = await events.forwardEvent({ type: "event_callback", team_id: "T1", event: { type: "message", channel: "C4", ts, user: "U2", text: "x" } });
  assert.equal(skip.skipped, "channel");
  const old = await events.forwardEvent({ type: "event_callback", team_id: "T1", event: { type: "message", channel: "C2", ts: `${nowS - 3600}.1`, user: "U2" } });
  assert.equal(old.skipped, "old");
}

// MCP: telegram tools are listed and the PDF dry run works
{
  const { POST } = await import("../api/mcp.js");
  const call = async (method, params) => {
    const res = await POST(new Request("https://x/api/mcp?key=k", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }));
    return (await res.json()).result;
  };
  const tools = (await call("tools/list", {})).tools.map((t) => t.name);
  for (const t of ["telegram_status", "telegram_send_message", "telegram_send_slack_file", "telegram_send_report_pdf"]) assert.ok(tools.includes(t), t);
  const dry = await call("tools/call", { name: "telegram_send_report_pdf", arguments: { filename: "t", header_title: "Báo cáo Hub · Ngày", title: "Khách tới Hub hôm nay", stats: [{ value: "6", label: "Lượt ghé" }], sections: [{ heading: "Đội ngũ", items: [{ title: "Vy", value: "3 lượt" }] }], dry_run: true } });
  assert.equal(dry.content[1].resource.mimeType, "application/pdf");
  assert.ok(Buffer.from(dry.content[1].resource.blob, "base64").subarray(0, 4).toString() === "%PDF");
  tg.length = 0;
  const sent = await call("tools/call", { name: "telegram_send_message", arguments: { text: "Report ngày 14/12" } });
  assert.match(sent.content[0].text, /Đã gửi 1 tin/);
  const bad = await call("tools/call", { name: "telegram_send_message", arguments: { text: "x", chat: "-999" } });
  assert.equal(bad.isError, true);
}

// Team permissions
{
  // Hub group: /khach works, Claude only gets usf-hub
  tg.length = 0;
  await telegram.handleUpdate(update("/khach", -1003));
  assert.match(lastTg().params.text, /lượt ghé/);
  claudeCalls = 0;
  await telegram.handleUpdate(update("/hoi hôm nay bao nhiêu khách member?", -1003));
  assert.deepEqual(lastClaudeTools.find((t) => t.name === "read_channel").input_schema.properties.workspace.enum, ["usf-hub"]);
  assert.equal(lastTg().params.text, "Hôm nay có 2 lượt khách member.");
  await telegram.handleUpdate(update("/slack", -1003));
  assert.match(lastTg().params.text, /chỉ dùng trong nhóm quản trị/);

  // RnD group: no Hub figures, no Hub report, Claude never called with Hub data
  await telegram.handleUpdate(update("/khach", -1004));
  assert.match(lastTg().params.text, /không có quyền xem số liệu Hub/);
  await telegram.handleUpdate(update("/report hub", -1004));
  assert.match(lastTg().params.text, /không xem được report của "hub"/);
  await telegram.handleUpdate(update("/report", -1004));
  assert.match(lastTg().params.text, /chưa có kênh report/);
  const calls = claudeCalls;
  await telegram.handleUpdate(update("/hoi hôm nay bao nhiêu khách?", -1004));
  assert.equal(claudeCalls, calls);
  assert.match(lastTg().params.text, /chưa được gán workspace Slack nào/);
  await telegram.handleUpdate(update("/quyen", -1004));
  assert.match(lastTg().params.text, /RnD: workspace usf-RnD[\s\S]*#00-general/);

  // Admin group: Hub report by team name
  await telegram.handleUpdate(update("/report hub", -1001));
  assert.equal(lastTg().method, "sendDocument");
  assert.match(lastTg().params.caption, /Hub · usf-hub #report-daily-task/);

  // Private chat from an unknown person: only ids
  await telegram.handleUpdate(update("/start", 42, { from: { id: 42 } }));
  assert.match(lastTg().params.text, /ID Telegram của bạn: 42/);

  // A new report file goes to the Hub group and the admin group
  tg.length = 0;
  const r = await events.forwardEvent({ type: "event_callback", team_id: "T1", event: { type: "message", subtype: "file_share", channel: "C3", ts: `${nowS - 5}.000100`, user: "U2" } });
  assert.equal(r.kind, "report", JSON.stringify(r));
  assert.deepEqual(r.chats.sort(), ["-1001", "-1003"]);
  const docs = tg.filter((c) => c.method === "sendDocument");
  assert.deepEqual(docs.map((d) => d.params.chat_id).sort(), ["-1001", "-1003"]);
  assert.match(docs[0].params.caption, /📊 usf-hub #report-daily-task · m\n2026\.12\.14 Hub report\.pdf/);
}

console.log("telegram tests passed");
