// Hub figures that need no AI: guest visits per day, latest Hub report file.

import { findWorkspace, listChannels, messagesBetween, dayStart, todayLabel, authorOf, cleanText, formatTime, downloadPrivate, fileInfo } from "./slack.js";

const GUEST_PREFIX = "khách-";

const LABELS = {
  "khách-member": "Member",
  "khách-vãng-lai-cafe": "Vãng lai cafe",
  "khách-đối-tác-av": "Đối tác/AV",
  "khách-nội-bộ": "Nội bộ",
};

function label(name) {
  return LABELS[name] || name.replace(GUEST_PREFIX, "");
}

// "hu 3 khách order ..." -> 3. Messages without a number count as 1 guest.
export function guestsIn(text) {
  const m = String(text || "").normalize("NFC").match(/(\d{1,3})\s*(khách|người|nguoi|khach|bạn|pax)/i);
  return m ? Number(m[1]) : 1;
}

export async function guestSummary(workspace = "usf-hub", offsetDays = 0) {
  const ws = await findWorkspace(workspace);
  const from = dayStart(offsetDays);
  const to = from + 86400;
  const chans = (await listChannels(ws)).filter((c) => c.name.normalize("NFC").startsWith(GUEST_PREFIX) && c.is_member);
  const rows = [];
  for (const ch of chans) {
    const msgs = (await messagesBetween(ws, ch.id, from, to)).filter((m) => !m.bot_id && m.subtype !== "bot_message");
    const visits = [];
    for (const m of msgs) {
      visits.push({
        time: formatTime(m.ts).slice(0, 5),
        guests: guestsIn(m.text),
        who: await authorOf(ws, m),
        text: (await cleanText(ws, m.text)).replace(/\s+/g, " ").trim(),
      });
    }
    rows.push({ channel: ch.name, label: label(ch.name), visits });
  }
  const totalVisits = rows.reduce((s, r) => s + r.visits.length, 0);
  const totalGuests = rows.reduce((s, r) => s + r.visits.reduce((a, v) => a + v.guests, 0), 0);
  return { day: todayLabel(offsetDays), rows, totalVisits, totalGuests };
}

export function formatGuestSummary(s, { details = true } = {}) {
  const lines = [`Khách tới Hub ${s.day}`, `${s.totalVisits} lượt ghé · khoảng ${s.totalGuests} khách`];
  for (const r of s.rows) {
    if (!r.visits.length) continue;
    const g = r.visits.reduce((a, v) => a + v.guests, 0);
    lines.push("", `${r.label}: ${r.visits.length} lượt · ${g} khách`);
    if (details) {
      for (const v of r.visits.slice(-10)) {
        const t = v.text.length > 90 ? `${v.text.slice(0, 90)}…` : v.text;
        lines.push(`  ${v.time} ${t} (${v.who})`);
      }
    }
  }
  if (!s.totalVisits) lines.push("", "Chưa có lượt ghé nào được ghi trong các kênh khách.");
  lines.push("", "Số khách đếm theo tin nhắn trong các kênh khách trên Slack; tin không ghi số người tính là 1.");
  return lines.join("\n");
}

// Newest Hub report PDF posted in the report channel (within `days`).
export async function latestReportFile(workspace = "usf-hub", channel = "report-daily-task", days = 7) {
  const ws = await findWorkspace(workspace);
  const chans = await listChannels(ws);
  const ch = chans.find((c) => c.name === channel);
  if (!ch) return null;
  const msgs = await messagesBetween(ws, ch.id, Date.now() / 1000 - days * 86400);
  for (const m of msgs.reverse()) {
    const f = (m.files || []).find((x) => /pdf/i.test(x.mimetype || x.filetype || "") || /\.pdf$/i.test(x.name || ""));
    if (f) return { ws, file: f, ts: m.ts };
  }
  return null;
}

export async function downloadSlackFile(ws, f) {
  if (!f.url_private_download && !f.url_private && f.id) f = await fileInfo(ws, f.id);
  const url = f.url_private_download || f.url_private;
  if (!url) throw new Error("Tệp không có link tải.");
  const { buf, type } = await downloadPrivate(ws, url);
  return { buf, filename: f.name || f.title || "file", mime: f.mimetype || type || "application/octet-stream" };
}

// Newest message with a file in any of a team's report channels (within `days`).
// Returns { ws, channel, files, ts } or null.
export async function latestTeamReport(team, days = 7) {
  let best = null;
  for (const wsName of team.workspaces) {
    let ws;
    try {
      ws = await findWorkspace(wsName);
    } catch {
      continue;
    }
    const chans = await listChannels(ws);
    for (const name of team.reports) {
      const ch = chans.find((c) => c.name.normalize("NFC").toLowerCase() === name);
      if (!ch || ch.is_member === false) continue;
      let msgs;
      try {
        msgs = await messagesBetween(ws, ch.id, Date.now() / 1000 - days * 86400);
      } catch {
        continue;
      }
      const hit = [...msgs].reverse().find((m) => (m.files || []).length);
      if (hit && (!best || Number(hit.ts) > Number(best.ts))) best = { ws, channel: ch.name, files: hit.files, ts: hit.ts };
    }
  }
  return best;
}
