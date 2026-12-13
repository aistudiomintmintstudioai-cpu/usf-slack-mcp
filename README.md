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

## Telegram bot (one bot for the whole company)

Same Vercel project. One Telegram bot, one group per team, set in `config/telegram.json`:

- `teams.<key>`: `workspaces` (Slack workspace of the team), `chats` (Telegram group ids), `users` (Telegram user ids allowed to message the bot privately), `forward` (Slack channels whose new messages go to the group), `reports` (Slack channels whose new posts and files go to the group).
- `admin`: `chats` and `users` that see every workspace. Reports of every team also go there (`receive_reports`), forwarded messages only if `receive_forwards` is true.
- Env shortcuts: `TELEGRAM_CHAT_ID` = admin group(s); `TELEGRAM_TEAM_CHATS` = team groups without editing the file, e.g. `rnd=-1001234,hub=-1005678`.

Permissions: a team's group only receives its own team's messages and reports, `/report` only gives its own reports, and `/hoi` lets Claude read only that team's workspace(s). `/khach` (Hub guest count) works only where usf-hub is readable. `/slack` (Events URL with key) works only in the admin group.

Jobs:
1. **Reports**: when a file or message is posted in a team's report channel, the bot sends it to the team's group (and the admin group). `/report` sends the newest one on demand (`/report sale` etc. in the admin group). MCP tools `telegram_send_message`, `telegram_send_slack_file`, `telegram_send_report_pdf`, `telegram_status` post only to enabled groups (default: first admin group).
2. **New Slack messages**: `/api/slack-events` receives Slack Events for every workspace (one URL for all), reads each message back from Slack, and forwards it per `forward`.
3. **Q&A**: `/hoi <question>`, a mention, a reply to the bot, or any private message from a listed user. Needs `ANTHROPIC_API_KEY`.

Commands: `/help`, `/id`, `/quyen` (what this group can see), `/report`, `/khach`, `/hoi`, `/slack`.

Setup:
- `TELEGRAM_BOT_TOKEN` env var (token from @BotFather; any env var name works). Redeploy.
- Open `https://<project>.vercel.app/api/telegram` once: it connects the bot (sets the webhook).
- Add the bot to each team's group and the admin group, send `/id` in each, put the ids in `config/telegram.json` (or the env shortcuts above). The bot ignores every chat not listed.
- Slack: in each workspace's app → Event Subscriptions → Request URL from `/slack` (admin group) → bot events `message.channels` and `message.groups` → Save, reinstall if asked. Invite the bot to private report channels.
- Optional: `ANTHROPIC_API_KEY` for free questions, `ANTHROPIC_MODEL` (default `claude-opus-5-5`; `claude-haiku-5-5` costs much less).

Fonts: DejaVu Sans (license in `assets/fonts`).

### Marketing report trên Telegram

- Mỗi sáng 8:00 (giờ Việt Nam) bot gửi Marketing report mới nhất trong kênh #report-daily của usf-marketing: một tin tóm tắt chữ to (do Claude viết) rồi tới các file PDF.
- Nhận report: nhóm của team `marketing` trong `config/telegram.json` (biến cũ `TELEGRAM_MARKETING_CHAT_ID` vẫn dùng được, tính là nhóm Marketing) và nhóm quản trị.
- `/marketing` hoặc `/report` trong nhóm Marketing gửi report mới nhất. Hỏi đáp trong nhóm Marketing chỉ đọc Slack của usf-marketing; nhóm quản trị đọc được mọi workspace.
- Tóm tắt và hỏi đáp cần `ANTHROPIC_API_KEY` (tính phí theo lượt dùng). Không có khoá thì bot vẫn gửi PDF.
