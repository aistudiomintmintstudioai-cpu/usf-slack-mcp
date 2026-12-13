# usf-slack-mcp

MCP connector ("USF Slack") for the company's Slack workspaces, deployed on Vercel at `/api/mcp`.

## Tools
- `list_workspaces`, `list_channels`, `read_channel`, `read_recent`, `search_messages` (read)
- `post_message` (send as the Daily Report bot)
- `get_file` – download a Slack file by id (shown as `[tệp: name (id: F...)]` in messages). Images (e.g. bill photos) come back as images Claude can read.
- `check_access` – shows each workspace bot's scopes (whether `files:read` is there).

## Configuration (Vercel environment variables)
- Slack bot tokens (`xoxb-...`): any variable name works. Every env var is scanned for bot tokens; each token's workspace is found with `auth.test`.
- `USF_MCP_KEY` (optional): access key checked against `?key=` in the connector URL. Until it is set, the key the connector already used keeps working (only its SHA-256 is in the code).
- `USF_TIMEZONE` (optional, default `Asia/Ho_Chi_Minh`).

Slack app scopes needed: `channels:read`, `groups:read`, `channels:history`, `groups:history`, `users:read`, `chat:write`, and `files:read` for `get_file`.

Deploys automatically to Vercel project usf-slack-mcp on push to main.
Endpoint: `https://usf-slack-mcp.vercel.app/api/mcp?key=...`

## Telegram bot

Same Vercel project, same Slack tokens.

- `GET /api/telegram` – points the bot's webhook at this deployment and shows which settings are present (never their values). Open it once after adding the variables below.
- `POST /api/telegram` – Telegram webhook. Only users in `TELEGRAM_ALLOWED_IDS`, only in private chats, get answers. Anyone can send `/id` to see their id. Questions are answered by Claude with the read-only Slack tools (no posting to Slack). `/report` sends the newest Marketing report.
- `api/telegram-report.js` – private scheduled function (`schedules` in `vercel.json`), 8:00 Asia/Ho_Chi_Minh (Hobby adds up to 15 min). Finds today's `YYYY.MM.DD Marketing report*.pdf` in usf-marketing #report-daily, waits up to 4 min if it isn't there yet, then sends a short large-print summary (a normal Telegram message, written by Claude from the PDF) plus the PDFs. If there is no report, it sends a one-line note.

Environment variables:
- `TELEGRAM_BOT_TOKEN` – from @BotFather.
- `TELEGRAM_ALLOWED_IDS` – Telegram user ids allowed to use the bot, comma separated.
- `TELEGRAM_REPORT_CHAT_IDS` (optional) – chats for the morning report; default `TELEGRAM_ALLOWED_IDS`. A group id (negative number) sends the report to everyone in that group.
- `ANTHROPIC_API_KEY` – Claude API key (billed per use). Without it, `/report` and the morning report still send the PDFs, with no summary and no Q&A.
- `ANTHROPIC_MODEL` (optional) – default: newest Claude Opus model.
- `REPORT_WORKSPACE`, `REPORT_CHANNEL`, `REPORT_NAME` (optional) – default `usf-marketing`, `C0CGJQH2NG0`, `Marketing report`.
