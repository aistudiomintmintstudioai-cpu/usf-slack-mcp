// Morning job: sends today's Marketing report to Telegram.
// Private function: only Vercel's scheduler can call it (see "schedules" in vercel.json).

import { handleSchedule } from "@vercel/schedules";
import { botToken, reportChatIds } from "../lib/telegram.js";
import { sendReport } from "../lib/report.js";

export const POST = handleSchedule(async (metadata) => {
  if (!botToken()) {
    console.log("telegram-report: TELEGRAM_BOT_TOKEN not set, skipping");
    return;
  }
  // Skip a late duplicate delivery (for example after an outage).
  if (Date.now() - metadata.scheduledAt.getTime() > 3 * 3600 * 1000) {
    console.log("telegram-report: occurrence too old, skipping", metadata.executionId);
    return;
  }
  // The report is usually posted around 7:50; wait up to 4 minutes if it isn't there yet.
  const result = await sendReport(reportChatIds(), { mode: "today", waitMs: 240_000 });
  console.log("telegram-report:", metadata.executionId, result);
});
