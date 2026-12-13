// Local test: mocks the Slack API and calls the MCP endpoint like Claude does.
import assert from "node:assert/strict";
import sharp from "sharp";

const KEY = process.env.TEST_KEY || "test-key-123";
process.env.USF_MCP_KEY = KEY;
process.env.SLACK_TOKENS_JSON = JSON.stringify({ hub: "xoxb-1-hub", sale: "xoxb-2-sale" });
process.env.SOME_OTHER = "not a token";

const now = Math.floor(Date.now() / 1000);
const bigJpeg = await sharp({ create: { width: 3000, height: 4000, channels: 3, background: "#fff" } }).jpeg().toBuffer();
const thumbJpeg = await sharp({ create: { width: 768, height: 1024, channels: 3, background: "#eee" } }).jpeg().toBuffer();

const calls = [];
globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  const token = (opts.headers?.Authorization || "").replace("Bearer ", "");
  const ws = token.includes("hub") ? "hub" : "sale";
  const ok = (body, headers = {}) =>
    new Response(JSON.stringify({ ok: true, ...body }), { headers: { "content-type": "application/json", ...headers } });
  if (url.startsWith("https://files.slack.com/")) {
    if (url.includes("thumb")) return new Response(thumbJpeg, { headers: { "content-type": "image/jpeg" } });
    return new Response(bigJpeg, { headers: { "content-type": "image/jpeg" } });
  }
  const method = url.split("/api/")[1];
  const params = Object.fromEntries(new URLSearchParams(opts.body?.toString() || ""));
  calls.push({ ws, method, params });
  switch (method) {
    case "auth.test":
      return ok(
        { team: ws === "hub" ? "usf-hub" : "usf-sale", team_id: ws === "hub" ? "T1" : "T2", url: `https://${ws}.slack.com/`, user_id: "UBOT" },
        { "x-oauth-scopes": ws === "hub" ? "channels:read,files:read" : "channels:read" }
      );
    case "users.list":
      return ok({ members: [{ id: "U1", profile: { display_name: "", real_name: "Tu Anh Tran" } }, { id: "U2", profile: { display_name: "m" } }] });
    case "conversations.list":
      return ok({
        channels: [
          { id: "C1", name: "khách-member", is_private: true, is_member: true, num_members: 11 },
          { id: "C2", name: "00-general", is_private: false, is_member: true, num_members: 11 },
          { id: "C3", name: "social", is_private: false, is_member: false, num_members: 9 },
        ],
      });
    case "conversations.history":
      if (params.channel === "C1" && ws === "hub")
        return ok({
          messages: [
            { ts: `${now - 3600}.000200`, user: "U1", text: "hu chị Đào order 1 americano", files: [{ id: "F111", title: "IMG_7009", name: "IMG_7009.jpg" }] },
            { ts: `${now - 7200}.000100`, user: "U2", text: "<@U1> ok", reply_count: 1 },
            { ts: `${now - 7300}.000100`, user: "U2", subtype: "channel_join", text: "joined" },
          ],
        });
      return ok({ messages: [] });
    case "conversations.replies":
      return ok({ messages: [{ ts: params.ts, user: "U2", text: "parent" }, { ts: `${now - 7000}.000300`, user: "U1", text: "Dạ" }] });
    case "files.info":
      if (ws !== "hub") return new Response(JSON.stringify({ ok: false, error: "missing_scope", needed: "files:read" }));
      return ok({
        file: {
          id: params.file, title: "IMG_7009", name: "IMG_7009.jpg", mimetype: "image/jpeg", size: bigJpeg.length,
          url_private_download: "https://files.slack.com/files-pri/T1-F111/download/img.jpg",
          thumb_1024: "https://files.slack.com/files-tmb/T1-F111/img_thumb_1024.jpg",
        },
      });
    case "chat.postMessage":
      return ok({ ts: "123.456" });
    default:
      return new Response(JSON.stringify({ ok: false, error: "unknown_method" }));
  }
};

const { POST, GET } = await import("../api/mcp.js");
let id = 0;
async function rpc(method, params, key = KEY) {
  const res = await POST(
    new Request(`https://usf-slack-mcp.vercel.app/api/mcp?key=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    })
  );
  return { status: res.status, body: await res.json() };
}
const tool = async (name, args = {}) => (await rpc("tools/call", { name, arguments: args })).body.result;

// future protocol version header must not break calls
{
  const res = await POST(
    new Request(`https://x/api/mcp?key=${KEY}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 999, method: "tools/list", params: {} }),
    })
  );
  assert.equal(res.status, 200, await res.clone().text());
  const fut = await rpc("initialize", { protocolVersion: "2026-07-28", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  assert.equal(fut.status, 200);
  console.log("future version negotiated to", fut.body.result.protocolVersion);
}

// auth
assert.equal((await rpc("tools/list", {}, "wrong")).status, 401);
assert.equal((await GET(new Request("https://x/api/mcp"))).status, 401);

const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
assert.equal(init.status, 200);
assert.equal(init.body.result.serverInfo.name, "usf-slack");

const tools = (await rpc("tools/list", {})).body.result.tools.map((t) => t.name);
console.log("tools:", tools.join(", "));
for (const t of ["list_workspaces", "list_channels", "read_channel", "read_recent", "search_messages", "post_message", "get_file", "check_access"])
  assert.ok(tools.includes(t), t);

let r = await tool("list_workspaces");
console.log(r.content[0].text);
assert.match(r.content[0].text, /^• usf-hub \(team: usf-hub, url: https:\/\/hub\.slack\.com\/\)\n• usf-sale/);

r = await tool("list_channels", { workspace: "usf-hub" });
console.log(r.content[0].text);
assert.match(r.content[0].text, /🔒khách-member \(ID: C1, 11 thành viên\)/);

r = await tool("read_channel", { workspace: "hub", channel: "#khách-member", hours: 24 });
console.log(r.content[0].text);
assert.match(r.content[0].text, /^#khách-member \(ID: C1\) – 3 tin trong 24 giờ qua/);
assert.match(r.content[0].text, /m: @Tu Anh Tran ok  \(ts=/);
assert.match(r.content[0].text, /    ↳ \[\d\d:\d\d \d\d-\d\d\] Tu Anh Tran: Dạ/);
assert.match(r.content[0].text, /\[tệp: IMG_7009 \(id: F111\)\]  \(ts=/);

r = await tool("read_recent", { hours: 6 });
console.log(r.content[0].text);
assert.match(r.content[0].text, /===== usf-hub: 3 tin trong 6 giờ qua =====\n--- #khách-member \(ID: C1\) ---/);
assert.match(r.content[0].text, /===== usf-sale: 0 tin trong 6 giờ qua =====\n\(không có tin nhắn\)/);
assert.ok(!calls.some((c) => c.method === "conversations.history" && c.params.channel === "C3"), "non-member channel read");

r = await tool("search_messages", { query: "AMERICANO" });
console.log(r.content[0].text);
assert.match(r.content[0].text, /^usf-hub #khách-member: \[\d\d:\d\d \d\d-\d\d\] Tu Anh Tran: hu chị Đào order 1 americano/);
r = await tool("search_messages", { query: "zzz" });
assert.match(r.content[0].text, /Không tìm thấy/);

r = await tool("get_file", { workspace: "usf-hub", file_id: "F111" });
assert.equal(r.content[1].type, "image");
const out = await sharp(Buffer.from(r.content[1].data, "base64")).metadata();
console.log("get_file:", r.content[0].text, out.width, "x", out.height, r.content[1].mimeType);
assert.equal(Math.max(out.width, out.height), 2000);

r = await tool("get_file", { workspace: "usf-hub", file_id: "F111", size: "thumb" });
const t2 = await sharp(Buffer.from(r.content[1].data, "base64")).metadata();
assert.equal(t2.height, 1024);

r = await tool("get_file", { workspace: "usf-sale", file_id: "F111" });
console.log("missing scope:", r.content[0].text);
assert.equal(r.isError, true);
assert.match(r.content[0].text, /chưa có quyền files:read/);

r = await tool("check_access");
console.log(r.content[0].text);
assert.match(r.content[0].text, /usf-sale: THIẾU files:read/);

r = await tool("post_message", { workspace: "usf-hub", channel: "00-general", text: "hi" });
assert.match(r.content[0].text, /Đã gửi vào #00-general/);

r = await tool("read_channel", { workspace: "nope", channel: "x" });
assert.equal(r.isError, true);

// legacy key path (no USF_MCP_KEY)
delete process.env.USF_MCP_KEY;
assert.equal((await rpc("tools/list", {}, KEY)).status, 401);
console.log("\nALL TESTS PASSED");
