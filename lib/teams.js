// Who sees what in the shared Telegram bot.
//
// config/telegram.json lists the teams. Each team has its Slack workspace(s),
// its Telegram group(s) ("chats"), people allowed to message the bot
// privately ("users", Telegram user ids), Slack channels whose new messages go
// to the team's group ("forward") and report channels whose new files go there
// ("reports").
//
// A team's group only gets and can only ask about its own workspaces.
// "admin" chats/users see every workspace and, by default, get every report.
// TELEGRAM_CHAT_ID (env, comma separated) is treated as an admin chat.
// TELEGRAM_TEAM_CHATS (env, optional) adds team chats without editing the
// file, e.g. "rnd=-1001234,hub=-1005678". TELEGRAM_MARKETING_CHAT_ID (older
// setting) adds chats to the "marketing" team.

import { readFileSync } from "node:fs";

let fileConfig = null;
function loadFileConfig() {
  if (fileConfig) return fileConfig;
  try {
    fileConfig = JSON.parse(readFileSync(new URL("../config/telegram.json", import.meta.url), "utf8"));
  } catch {
    fileConfig = {};
  }
  return fileConfig;
}

// For tests.
export function setTeamsConfig(cfg) {
  fileConfig = cfg;
}

const ids = (v) => (Array.isArray(v) ? v : String(v || "").split(/[,\s]+/)).map((s) => String(s).trim()).filter(Boolean);
export const norm = (s) => String(s || "").normalize("NFC").trim().toLowerCase().replace(/^#/, "");
const wsKey = (s) => norm(s).replace(/^usf-/, "");

export function teamsConfig(env = process.env) {
  const cfg = loadFileConfig();
  const teams = Object.entries(cfg.teams || {}).map(([key, t]) => ({
    key,
    name: t.name || key,
    workspaces: ids(t.workspaces),
    chats: ids(t.chats),
    users: ids(t.users),
    forward: ids(t.forward).map(norm),
    reports: ids(t.reports).map(norm),
  }));
  for (const pair of String(env.TELEGRAM_TEAM_CHATS || "").split(/[,\s]+/).filter(Boolean)) {
    const [k, chat] = pair.split("=").map((s) => s && s.trim());
    const t = teams.find((x) => norm(x.key) === norm(k));
    if (t && chat && !t.chats.includes(chat)) t.chats.push(chat);
  }
  // Older setting from the Marketing bot: TELEGRAM_MARKETING_CHAT_ID / marketing_chats
  // now just add chats to the "marketing" team.
  const mkt = teams.find((t) => t.key === "marketing");
  if (mkt) for (const c of [...ids(cfg.marketing_chats), ...ids(env.TELEGRAM_MARKETING_CHAT_ID)]) if (!mkt.chats.includes(c)) mkt.chats.push(c);
  const a = cfg.admin || {};
  const admin = {
    chats: [...new Set([...ids(a.chats), ...ids(env.TELEGRAM_CHAT_ID)])],
    users: ids(a.users),
    receiveReports: a.receive_reports !== false,
    receiveForwards: a.receive_forwards === true,
  };
  return { teams, admin };
}

// Access for one Telegram chat (and the person writing, for private chats).
// Returns null when the chat is not enabled.
export function accessFor(chatId, { userId, isPrivate = false } = {}, env = process.env) {
  const { teams, admin } = teamsConfig(env);
  const chat = String(chatId);
  const user = userId !== undefined && userId !== null ? String(userId) : null;
  const isAdmin = admin.chats.includes(chat) || (isPrivate && user && admin.users.includes(user));
  if (isAdmin) return { admin: true, teams, workspaces: null, label: "Quản trị (mọi team)" };
  const mine = teams.filter((t) => t.chats.includes(chat) || (isPrivate && user && t.users.includes(user)));
  if (!mine.length) return null;
  return {
    admin: false,
    teams: mine,
    workspaces: [...new Set(mine.flatMap((t) => t.workspaces))],
    label: mine.map((t) => t.name).join(", "),
  };
}

// Can this access read this Slack workspace?
export function canRead(access, workspaceName) {
  if (!access) return false;
  if (access.admin) return true;
  return access.workspaces.some((w) => wsKey(w) === wsKey(workspaceName));
}

export function allChats(env = process.env) {
  const { teams, admin } = teamsConfig(env);
  return [...new Set([...admin.chats, ...teams.flatMap((t) => t.chats)])];
}

export function teamsForWorkspace(workspaceName, env = process.env) {
  return teamsConfig(env).teams.filter((t) => t.workspaces.some((w) => wsKey(w) === wsKey(workspaceName)));
}

// Where a new Slack message should go: { kind: "forward" | "report", chats } or null.
export function routeMessage(workspaceName, channelName, env = process.env) {
  const { admin } = teamsConfig(env);
  const ch = norm(channelName);
  const teams = teamsForWorkspace(workspaceName, env);
  const reportTeams = teams.filter((t) => t.reports.includes(ch));
  if (reportTeams.length) {
    const chats = reportTeams.flatMap((t) => t.chats);
    if (admin.receiveReports) chats.push(...admin.chats);
    return { kind: "report", teams: reportTeams, chats: [...new Set(chats)] };
  }
  const fwdTeams = teams.filter((t) => t.forward.includes(ch));
  if (fwdTeams.length) {
    const chats = fwdTeams.flatMap((t) => t.chats);
    if (admin.receiveForwards) chats.push(...admin.chats);
    return { kind: "forward", teams: fwdTeams, chats: [...new Set(chats)] };
  }
  return null;
}
