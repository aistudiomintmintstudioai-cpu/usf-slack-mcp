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

Same Vercel project, three jobs:

1. **Reports to Telegram** (MCP tools, used only after the report is approved): `telegram_send_message`, `telegram_send_slack_file` (e.g. the Hub report PDF from Slack), `telegram_send_report_pdf` (builds a phone-sized PDF in the USofa Hub style, `dry_run` to preview), `telegram_status`.
2. **#00-general → Telegram**: `/api/slack-events` receives Slack Events (`message.channels`) and forwards new messages of the channels in `config/telegram.json` → `forward`. Each message is read back from Slack before forwarding. Request URL comes from the bot: send `/slack` in the group.
3. **Q&A in the group**: `/khach`, `/khach qua`, `/report` work without AI. `/hoi <question>`, a mention or a reply to the bot asks Claude with read-only tools over usf-hub (needs `ANTHROPIC_API_KEY`).

Setup:
- `TELEGRAM_BOT_TOKEN` env var (token from @BotFather; any env var name works). Redeploy.
- Open `https://<project>.vercel.app/api/telegram` once: it connects the bot (sets the webhook).
- Add the bot to the group, send `/id`, put the id in `config/telegram.json` → `chats` (or `TELEGRAM_CHAT_ID`). The bot ignores every chat not listed.
- Optional: `ANTHROPIC_API_KEY` for free questions, `ANTHROPIC_MODEL` (default `claude-opus-5-5`; `claude-haiku-5-5` costs much less).

Fonts: DejaVu Sans (license in `assets/fonts`).

### Marketing report trên Telegram

- Mỗi sáng 8:00 (giờ Việt Nam) bot gửi Marketing report mới nhất trong kênh #report-daily của usf-marketing: một tin tóm tắt chữ to (do Claude viết) rồi tới các file PDF.
- Chat nhận report đặt bằng biến môi trường `TELEGRAM_MARKETING_CHAT_ID` trên Vercel (nhiều chat thì cách nhau bằng dấu phẩy), hoặc `marketing_chats` trong `config/telegram.json`. Lấy mã chat bằng lệnh `/id` với bot.
- Trong chat đó: `/marketing` gửi report mới nhất; trong tin nhắn riêng, hỏi thẳng thì bot đọc Slack của mọi workspace (chỉ đọc, không gửi gì vào Slack).
- Tóm tắt và hỏi đáp cần `ANTHROPIC_API_KEY` (tính phí theo lượt dùng). Không có khoá thì bot vẫn gửi PDF.
