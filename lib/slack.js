// Slack helpers: workspace discovery, API calls, message formatting.
//
// Bot tokens are found automatically: every environment variable is scanned
// for Slack bot tokens (xoxb-...), whatever the variable is called and whether
// it holds one token or a JSON/comma list of tokens. Each token is identified
// with auth.test, and the workspace name is the Slack team name.

const TZ = process.env.USF_TIMEZONE || "Asia/Ho_Chi_Minh";

// Order used when listing workspaces (others follow, by name).
const PREFERRED_ORDER = [
  "usf-marketing",
  "usf-hub",
  "usf-design",
  "usf-dev",
  "usf-rnd",
  "usf-export-project",
  "usf-sale",
];

export function findTokens(env = process.env) {
  const bot = new Set();
  const user = new Set();
  for (const [name, value] of Object.entries(env)) {
    if (typeof value !== "string" || !value.includes("xox")) continue;
    if (/^(npm_|VERCEL_GIT_)/i.test(name)) continue;
    for (const m of value.matchAll(/xox([bp])-[A-Za-z0-9-]+/g)) {
      (m[1] === "b" ? bot : user).add(m[0]);
    }
  }
  return bot.size ? [...bot] : [...user];
}

export async function slackApi(token, method, params = {}, { scopes = false } = {}) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) body.set(k, String(v));
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`https://slack.com/api/${method}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
      },
      body,
    });
    if (res.status === 429) {
      const wait = Math.min(Number(res.headers.get("retry-after") || 1), 10);
      await sleep(wait * 1000);
      continue;
    }
    const data = await res.json();
    if (scopes) data.__scopes = res.headers.get("x-oauth-scopes") || "";
    return data;
  }
  return { ok: false, error: "ratelimited" };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export class SlackError extends Error {}

async function call(ws, method, params) {
  const data = await slackApi(ws.token, method, params);
  if (!data.ok && data.error === "missing_scope") {
    const err = new SlackError(
      `Bot ở ${ws.name} chưa có quyền ${data.needed || ""} (${method}). Cần thêm quyền này cho app Slack "Daily Report" của workspace đó rồi bấm cài lại app (Reinstall).`
    );
    err.slack = data;
    throw err;
  }
  if (!data.ok) {
    const err = new SlackError(`${method}: ${data.error}${data.needed ? ` (cần quyền ${data.needed})` : ""}`);
    err.slack = data;
    throw err;
  }
  return data;
}

// ---------- workspaces ----------

let workspacesPromise = null;

export function resetWorkspaces() {
  workspacesPromise = null;
}

export function getWorkspaces() {
  if (!workspacesPromise) {
    workspacesPromise = loadWorkspaces().catch((e) => {
      workspacesPromise = null;
      throw e;
    });
  }
  return workspacesPromise;
}

async function loadWorkspaces() {
  const tokens = findTokens();
  const results = await Promise.all(
    tokens.map(async (token) => {
      try {
        const a = await slackApi(token, "auth.test", {}, { scopes: true });
        if (!a.ok) return null;
        return {
          token,
          name: a.team,
          team: a.team,
          teamId: a.team_id,
          url: a.url,
          botUserId: a.user_id,
          scopes: a.__scopes,
          users: null,
          channels: null,
        };
      } catch {
        return null;
      }
    })
  );
  const seen = new Set();
  const list = results.filter((w) => w && !seen.has(w.teamId) && seen.add(w.teamId));
  const rank = (w) => {
    const i = PREFERRED_ORDER.indexOf(w.name.toLowerCase());
    return i === -1 ? PREFERRED_ORDER.length : i;
  };
  list.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  if (!list.length) workspacesPromise = null;
  return list;
}

function subdomain(url) {
  try {
    return new URL(url).hostname.split(".")[0].toLowerCase();
  } catch {
    return "";
  }
}

export async function findWorkspace(name) {
  const list = await getWorkspaces();
  const q = String(name || "").trim().toLowerCase();
  const ws =
    list.find((w) => w.name.toLowerCase() === q) ||
    list.find((w) => w.teamId.toLowerCase() === q) ||
    list.find((w) => subdomain(w.url) === q) ||
    list.find((w) => w.name.toLowerCase().replace(/^usf-/, "") === q.replace(/^usf-/, ""));
  if (!ws) {
    throw new SlackError(
      `Không tìm thấy workspace "${name}". Các workspace có: ${list.map((w) => w.name).join(", ")}`
    );
  }
  return ws;
}

// ---------- users ----------

async function userMap(ws) {
  if (ws.users) return ws.users;
  const map = new Map();
  let cursor;
  try {
    do {
      const d = await call(ws, "users.list", { limit: 200, cursor });
      for (const u of d.members || []) map.set(u.id, displayName(u));
      cursor = d.response_metadata?.next_cursor;
    } while (cursor);
  } catch {
    // keep whatever we have; unknown ids fall back to users.info
  }
  ws.users = map;
  return map;
}

function displayName(u) {
  const p = u.profile || {};
  return p.display_name || p.real_name || u.real_name || u.name || u.id;
}

export async function nameOf(ws, id) {
  if (!id) return null;
  const map = await userMap(ws);
  if (map.has(id)) return map.get(id);
  try {
    const d = await call(ws, "users.info", { user: id });
    const n = displayName(d.user);
    map.set(id, n);
    return n;
  } catch {
    map.set(id, id);
    return id;
  }
}

// ---------- channels ----------

export async function listChannels(ws, { force = false } = {}) {
  if (ws.channels && !force && Date.now() - ws.channelsAt < 5 * 60 * 1000) return ws.channels;
  const out = [];
  let cursor;
  do {
    const d = await call(ws, "conversations.list", {
      types: "public_channel,private_channel",
      exclude_archived: true,
      limit: 1000,
      cursor,
    });
    out.push(...(d.channels || []));
    cursor = d.response_metadata?.next_cursor;
  } while (cursor);
  ws.channels = out;
  ws.channelsAt = Date.now();
  return out;
}

export async function findChannel(ws, channel) {
  const q = String(channel || "").trim().replace(/^#/, "");
  const lower = q.toLowerCase();
  const list = await listChannels(ws);
  const ch =
    list.find((c) => c.id === q) ||
    list.find((c) => c.name === q) ||
    list.find((c) => c.name.toLowerCase() === lower) ||
    list.find((c) => c.name.normalize("NFC").toLowerCase() === lower.normalize("NFC"));
  if (ch) return ch;
  if (/^[CGD][A-Z0-9]{6,}$/.test(q)) {
    const d = await call(ws, "conversations.info", { channel: q });
    return d.channel;
  }
  throw new SlackError(`Không tìm thấy kênh "${channel}" trong ${ws.name}. Kênh private cần mời bot vào trước.`);
}

// ---------- messages ----------

async function history(ws, channelId, oldest, latest) {
  const out = [];
  let cursor;
  do {
    const d = await call(ws, "conversations.history", {
      channel: channelId,
      oldest,
      latest,
      limit: 200,
      cursor,
    });
    out.push(...(d.messages || []));
    cursor = d.has_more ? d.response_metadata?.next_cursor : null;
  } while (cursor && out.length < 5000);
  return out;
}

async function replies(ws, channelId, ts) {
  const out = [];
  let cursor;
  do {
    const d = await call(ws, "conversations.replies", { channel: channelId, ts, limit: 200, cursor });
    out.push(...(d.messages || []).filter((m) => m.ts !== ts));
    cursor = d.has_more ? d.response_metadata?.next_cursor : null;
  } while (cursor && out.length < 1000);
  return out;
}

export function formatTime(ts) {
  const d = new Date(Number(ts) * 1000);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: TZ,
      hour: "2-digit",
      minute: "2-digit",
      day: "2-digit",
      month: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(d)
      .map((p) => [p.type, p.value])
  );
  return `${parts.hour}:${parts.minute} ${parts.day}-${parts.month}`;
}

export async function cleanText(ws, text) {
  if (!text) return "";
  const ids = [...new Set([...text.matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g)].map((m) => m[1]))];
  const names = new Map();
  for (const id of ids) names.set(id, await nameOf(ws, id));
  return text.replace(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g, (_, id) => `@${names.get(id) || id}`);
}

function fileTag(f) {
  const label = f.title || f.name || "tệp";
  return f.id ? ` [tệp: ${label} (id: ${f.id})]` : ` [tệp: ${label}]`;
}

export async function authorOf(ws, m) {
  if (m.user) return nameOf(ws, m.user);
  if (m.bot_profile?.name) return m.bot_profile.name;
  if (m.username) return m.username;
  return "bot";
}

async function formatMessage(ws, m, { reply = false } = {}) {
  const who = await authorOf(ws, m);
  const text = (await cleanText(ws, m.text)).trimEnd();
  const files = (m.files || []).map(fileTag).join("");
  if (reply) return `    ↳ [${formatTime(m.ts)}] ${who}: ${text}${files}`;
  return `[${formatTime(m.ts)}] ${who}: ${text}${files}  (ts=${m.ts})`;
}

export const SKIP_SUBTYPES = new Set(["channel_join", "channel_leave", "channel_purpose", "channel_topic", "channel_name", "group_join", "group_leave"]);

// Returns { count, lines } for one channel in the last `hours`.
export async function channelMessages(ws, channel, hours) {
  const oldest = (Date.now() / 1000 - hours * 3600).toFixed(6);
  const msgs = (await history(ws, channel.id, oldest))
    .filter((m) => !SKIP_SUBTYPES.has(m.subtype))
    .sort((a, b) => Number(a.ts) - Number(b.ts));
  const lines = [];
  let count = 0;
  for (const m of msgs) {
    lines.push(await formatMessage(ws, m));
    count++;
    if (m.reply_count > 0) {
      try {
        const reps = (await replies(ws, channel.id, m.ts)).sort((a, b) => Number(a.ts) - Number(b.ts));
        for (const r of reps) {
          lines.push(await formatMessage(ws, r, { reply: true }));
          count++;
        }
      } catch {
        // ignore thread errors
      }
    }
  }
  return { count, lines };
}

export function memberChannels(channels) {
  return channels.filter((c) => c.is_member);
}

export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function postMessage(ws, channel, text, thread_ts) {
  const ch = await findChannel(ws, channel);
  const d = await call(ws, "chat.postMessage", { channel: ch.id, text, thread_ts, unfurl_links: false });
  return { channel: ch, ts: d.ts };
}

// ---------- files ----------

export async function fileInfo(ws, fileId) {
  const d = await call(ws, "files.info", { file: fileId });
  return d.file;
}

export async function downloadPrivate(ws, url) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${ws.token}` }, redirect: "follow" });
  if (!res.ok) throw new SlackError(`Tải file lỗi HTTP ${res.status}`);
  const type = res.headers.get("content-type") || "";
  const buf = Buffer.from(await res.arrayBuffer());
  if (type.includes("text/html") && buf.subarray(0, 200).toString().toLowerCase().includes("<!doctype html")) {
    throw new SlackError(
      "Slack trả về trang đăng nhập thay vì file. Bot cần quyền files:read (thêm quyền rồi cài lại app Slack)."
    );
  }
  return { buf, type };
}

// ---------- helpers for the Telegram bot ----------

// Top-level messages of a channel between two unix times (seconds), oldest first.
export async function messagesBetween(ws, channelId, oldestSec, latestSec) {
  const msgs = await history(ws, channelId, Number(oldestSec).toFixed(6), latestSec ? Number(latestSec).toFixed(6) : undefined);
  return msgs.filter((m) => !SKIP_SUBTYPES.has(m.subtype)).sort((a, b) => Number(a.ts) - Number(b.ts));
}

// Read one message back from Slack (used to check an incoming event is real).
export async function fetchMessage(ws, channelId, ts, threadTs) {
  if (threadTs && threadTs !== ts) {
    const d = await call(ws, "conversations.replies", { channel: channelId, ts: threadTs, oldest: ts, latest: ts, inclusive: true, limit: 5 });
    return (d.messages || []).find((m) => m.ts === ts) || null;
  }
  const d = await call(ws, "conversations.history", { channel: channelId, oldest: ts, latest: ts, inclusive: true, limit: 1 });
  return (d.messages || []).find((m) => m.ts === ts) || null;
}

export async function channelInfo(ws, channelId) {
  const list = await listChannels(ws);
  const hit = list.find((c) => c.id === channelId);
  if (hit) return hit;
  const d = await call(ws, "conversations.info", { channel: channelId });
  return d.channel;
}

// Start of a day (00:00) in the company time zone, as unix seconds.
// offsetDays: 0 = today, -1 = yesterday.
export function dayStart(offsetDays = 0, now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(now)
      .map((p) => [p.type, p.value])
  );
  // Asia/Ho_Chi_Minh has no daylight saving; read the zone offset once.
  const probe = new Date(`${parts.year}-${parts.month}-${parts.day}T12:00:00Z`);
  const local = new Date(probe.toLocaleString("en-US", { timeZone: TZ }));
  const offsetMs = local.getTime() - probe.getTime();
  const midnightUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) - offsetMs;
  return midnightUtc / 1000 + offsetDays * 86400;
}

export function todayLabel(offsetDays = 0, now = new Date()) {
  const d = new Date((dayStart(offsetDays, now) + 43200) * 1000);
  return new Intl.DateTimeFormat("vi-VN", { timeZone: TZ, weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" }).format(d);
}

export const TIMEZONE = TZ;
