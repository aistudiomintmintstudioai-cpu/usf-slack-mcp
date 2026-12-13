// Morning job: sends today's Marketing report to the Marketing chats on Telegram.
// Private function: only Vercel's scheduler can call it (see "schedules" in vercel.json).

import { handleSchedule } from "@vercel/schedules";
import { findBotToken, telegramConfig } from "../lib/telegram.js";
import { sendReport } from "../lib/marketing.js";

export const POST = handleSchedule(async (metadata) => {
  if (!findBotToken()) {
    console.log("telegram-report: no Telegram bot token, skipping");
    return;
  }
  const chats = telegramConfig().marketingChats;
  if (!chats.length) {
    console.log("telegram-report: no Marketing chat set (TELEGRAM_MARKETING_CHAT_ID), skipping");
    return;
  }
  // Skip a late duplicate delivery (for example after an outage).
  if (Date.now() - metadata.scheduledAt.getTime() > 3 * 3600 * 1000) {
    console.log("telegram-report: occurrence too old, skipping", metadata.executionId);
    return;
  }
  // The report is usually posted around 7:50; wait up to 4 minutes if it isn't there yet.
  const result = await sendReport(chats, { mode: "today", waitMs: 240_000 });
  console.log("telegram-report:", metadata.executionId, result);
});
