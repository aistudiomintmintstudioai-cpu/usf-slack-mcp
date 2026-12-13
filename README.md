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
