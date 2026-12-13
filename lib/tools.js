import { z } from "zod";
import {
  SlackError,
  getWorkspaces,
  resetWorkspaces,
  findWorkspace,
  listChannels,
  findChannel,
  channelMessages,
  memberChannels,
  mapLimit,
  postMessage,
  fileInfo,
  downloadPrivate,
} from "./slack.js";
import {
  TelegramError,
  findBotToken,
  telegramConfig,
  resolveChat,
  getMe,
  tgApi,
  sendText,
  sendDocument,
  sendPhoto,
} from "./telegram.js";
import { renderReportPdf } from "./report-pdf.js";
import { downloadSlackFile } from "./hub.js";
import { assistantEnabled, assistantModel } from "./assistant.js";

const text = (t) => ({ content: [{ type: "text", text: t }] });
const fail = (t) => ({ content: [{ type: "text", text: t }], isError: true });

function wrap(fn) {
  return async (args) => {
    try {
      return await fn(args || {});
    } catch (e) {
      if (e instanceof SlackError || e instanceof TelegramError) return fail(e.message);
      console.error(e);
      return fail(`Lỗi: ${e?.message || e}`);
    }
  };
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: true };

async function targetWorkspaces(workspace) {
  if (workspace && String(workspace).trim()) return [await findWorkspace(workspace)];
  const list = await getWorkspaces();
  if (!list.length) throw new SlackError("Không có workspace nào: chưa cấu hình token bot Slack.");
  return list;
}

// Max image side sent to Claude. Bills stay readable at this size.
const MAX_SIDE = 2000;
const MAX_IMAGE_BYTES = 3_500_000;

async function toClaudeImage(buf, mimetype) {
  const direct = ["image/jpeg", "image/png", "image/gif", "image/webp"];
  try {
    const sharp = (await import("sharp")).default;
    const img = sharp(buf, { failOn: "none" }).rotate();
    const meta = await img.metadata();
    const big = Math.max(meta.width || 0, meta.height || 0) > MAX_SIDE;
    if (!big && direct.includes(mimetype) && buf.length <= MAX_IMAGE_BYTES) {
      return { data: buf.toString("base64"), mimeType: mimetype };
    }
    const out = await img
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
    return { data: out.toString("base64"), mimeType: "image/jpeg" };
  } catch {
    if (direct.includes(mimetype) && buf.length <= MAX_IMAGE_BYTES) {
      return { data: buf.toString("base64"), mimeType: mimetype };
    }
    return null;
  }
}

function largestThumb(f) {
  for (const k of ["thumb_1024", "thumb_960", "thumb_800", "thumb_720", "thumb_480", "thumb_360"]) {
    if (f[k]) return f[k];
  }
  return null;
}

function fileMeta(ws, f) {
  const kb = f.size ? `${Math.round(f.size / 1024)} KB` : "?";
  return `Tệp ${f.title || f.name} (id: ${f.id}) trong ${ws.name} · ${f.mimetype || f.filetype} · ${kb}`;
}

export function registerTools(server) {
  server.registerTool(
    "list_workspaces",
    {
      description: "Liệt kê các workspace Slack của công ty mà connector này truy cập được.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    wrap(async () => {
      const list = await getWorkspaces();
      if (!list.length) return fail("Không có workspace nào: chưa cấu hình token bot Slack.");
      return text(list.map((w) => `• ${w.name} (team: ${w.team}, url: ${w.url})`).join("\n"));
    })
  );

  server.registerTool(
    "list_channels",
    {
      description: "Liệt kê các kênh của một workspace. Kênh private chỉ hiện khi bot đã được mời vào.",
      inputSchema: { workspace: z.string().describe("Tên workspace, ví dụ usf-hub") },
      annotations: READ_ONLY,
    },
    wrap(async ({ workspace }) => {
      const ws = await findWorkspace(workspace);
      const chans = await listChannels(ws, { force: true });
      if (!chans.length) return text("(không có kênh nào)");
      return text(
        chans
          .map((c) => `${c.is_private ? "🔒" : "#"}${c.name} (ID: ${c.id}, ${c.num_members ?? "?"} thành viên)`)
          .join("\n")
      );
    })
  );

  server.registerTool(
    "read_channel",
    {
      description:
        "Đọc tin nhắn (kèm reply trong thread) của một kênh trong N giờ gần nhất. Mỗi tin có ts để trả lời trong thread. Tệp đính kèm hiện dạng [tệp: tên (id: F...)]; dùng get_file với id đó để xem ảnh hoặc nội dung tệp.",
      inputSchema: {
        workspace: z.string(),
        channel: z.string().describe("Tên kênh (vd #task hoặc task) hoặc ID kênh"),
        hours: z.number().min(1).max(720).default(24),
      },
      annotations: READ_ONLY,
    },
    wrap(async ({ workspace, channel, hours = 24 }) => {
      const ws = await findWorkspace(workspace);
      const ch = await findChannel(ws, channel);
      const { count, lines } = await channelMessages(ws, ch, hours);
      return text(
        `#${ch.name} (ID: ${ch.id}) – ${count} tin trong ${hours} giờ qua\n\n${lines.length ? lines.join("\n") : "(không có tin nhắn)"}`
      );
    })
  );

  server.registerTool(
    "read_recent",
    {
      description:
        "Đọc tin nhắn của mọi kênh bot vào được trong N giờ gần nhất, ở một workspace hoặc tất cả workspace. Dùng để tóm tắt, tìm việc cần làm hoặc câu hỏi chưa trả lời. Tệp đính kèm có id để xem bằng get_file.",
      inputSchema: {
        hours: z.number().min(1).max(168).default(24),
        workspace: z.string().optional().describe("Bỏ trống để đọc tất cả workspace"),
      },
      annotations: READ_ONLY,
    },
    wrap(async ({ hours = 24, workspace }) => {
      const wss = await targetWorkspaces(workspace);
      const blocks = await Promise.all(
        wss.map(async (ws) => {
          try {
            const chans = memberChannels(await listChannels(ws));
            const results = await mapLimit(chans, 6, async (ch) => {
              try {
                return { ch, ...(await channelMessages(ws, ch, hours)) };
              } catch {
                return { ch, count: 0, lines: [] };
              }
            });
            const total = results.reduce((s, r) => s + r.count, 0);
            const body = results
              .filter((r) => r.count > 0)
              .map((r) => `--- #${r.ch.name} (ID: ${r.ch.id}) ---\n${r.lines.join("\n")}`)
              .join("\n\n");
            return `===== ${ws.name}: ${total} tin trong ${hours} giờ qua =====\n${body || "(không có tin nhắn)"}`;
          } catch (e) {
            return `===== ${ws.name}: lỗi =====\n${e.message}`;
          }
        })
      );
      return text(blocks.join("\n\n"));
    })
  );

  server.registerTool(
    "search_messages",
    {
      description:
        "Tìm tin nhắn chứa từ khoá (không phân biệt hoa thường) trong N ngày gần nhất, ở một hoặc tất cả workspace.",
      inputSchema: {
        query: z.string().min(1),
        days: z.number().min(1).max(90).default(7),
        workspace: z.string().optional(),
      },
      annotations: READ_ONLY,
    },
    wrap(async ({ query, days = 7, workspace }) => {
      const q = query.toLowerCase().normalize("NFC");
      const wss = await targetWorkspaces(workspace);
      const found = [];
      await Promise.all(
        wss.map(async (ws) => {
          let chans;
          try {
            chans = memberChannels(await listChannels(ws));
          } catch {
            return;
          }
          await mapLimit(chans, 6, async (ch) => {
            try {
              const { lines } = await channelMessages(ws, ch, days * 24);
              for (const block of lines) {
                for (const line of block.split("\n")) {
                  if (line.toLowerCase().normalize("NFC").includes(q)) {
                    found.push(`${ws.name} #${ch.name}: ${line.trim()}`);
                  }
                }
              }
            } catch {
              // skip unreadable channel
            }
          });
        })
      );
      if (!found.length) return text(`Không tìm thấy tin nhắn nào chứa "${query}" trong ${days} ngày qua.`);
      const max = 300;
      const more = found.length > max ? `\n… và ${found.length - max} kết quả nữa` : "";
      return text(found.slice(0, max).join("\n") + more);
    })
  );

  server.registerTool(
    "post_message",
    {
      description:
        "Gửi tin nhắn vào một kênh với tên bot Daily Report. Truyền thread_ts để trả lời trong thread. Luôn hỏi người dùng duyệt nội dung trước khi gửi.",
      inputSchema: {
        workspace: z.string(),
        channel: z.string(),
        text: z.string().min(1).max(30000).describe("Nội dung, định dạng Slack mrkdwn"),
        thread_ts: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    wrap(async ({ workspace, channel, text: body, thread_ts }) => {
      const ws = await findWorkspace(workspace);
      const { channel: ch, ts } = await postMessage(ws, channel, body, thread_ts);
      return text(`Đã gửi vào #${ch.name} trong ${ws.name} (ts=${ts}).`);
    })
  );

  server.registerTool(
    "get_file",
    {
      description:
        "Tải một tệp Slack theo id (dạng F..., thấy trong [tệp: tên (id: F...)]) để xem. Ảnh (vd ảnh bill) được trả về dạng hình để đọc số tiền; tệp chữ trả về nội dung; PDF trả về tệp. size='full' (mặc định) lấy ảnh gốc thu nhỏ còn tối đa 2000px; size='thumb' lấy ảnh xem trước nhỏ hơn.",
      inputSchema: {
        workspace: z.string().describe("Tên workspace, ví dụ usf-hub"),
        file_id: z.string().describe("ID tệp, ví dụ F0ABC123"),
        size: z.enum(["full", "thumb"]).default("full"),
      },
      annotations: READ_ONLY,
    },
    wrap(async ({ workspace, file_id, size = "full" }) => {
      const ws = await findWorkspace(workspace);
      const id = String(file_id).trim().replace(/[^A-Za-z0-9]/g, "");
      const f = await fileInfo(ws, id);
      const meta = fileMeta(ws, f);
      const mime = f.mimetype || "";

      if (mime.startsWith("image/")) {
        const thumb = largestThumb(f);
        const tries = size === "thumb" ? [thumb, f.url_private_download || f.url_private] : [f.url_private_download || f.url_private, thumb];
        for (const url of tries.filter(Boolean)) {
          const { buf, type } = await downloadPrivate(ws, url);
          const img = await toClaudeImage(buf, (type.split(";")[0] || mime).trim());
          if (img) return { content: [{ type: "text", text: meta }, { type: "image", ...img }] };
        }
        return fail(`${meta}\nKhông chuyển được ảnh này sang dạng xem được.`);
      }

      const url = f.url_private_download || f.url_private;
      if (!url) return text(`${meta}\n(tệp không có nội dung tải về)`);

      if (mime.startsWith("text/") || /json|xml|csv|javascript/.test(mime)) {
        const { buf } = await downloadPrivate(ws, url);
        const s = buf.toString("utf8");
        const cut = s.length > 100_000 ? `${s.slice(0, 100_000)}\n… (cắt bớt)` : s;
        return text(`${meta}\n\n${cut}`);
      }

      if (f.size && f.size > 8_000_000) return text(`${meta}\nTệp quá lớn để tải qua connector.`);
      const { buf } = await downloadPrivate(ws, url);
      return {
        content: [
          { type: "text", text: meta },
          {
            type: "resource",
            resource: { uri: `slack://${ws.teamId}/files/${f.id}`, mimeType: mime || "application/octet-stream", blob: buf.toString("base64") },
          },
        ],
      };
    })
  );

  server.registerTool(
    "check_access",
    {
      description:
        "Kiểm tra quyền của bot ở từng workspace (vd đã có files:read để đọc ảnh chưa).",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    wrap(async () => {
      resetWorkspaces();
      const list = await getWorkspaces();
      if (!list.length) return fail("Không có workspace nào: chưa cấu hình token bot Slack.");
      return text(
        list
          .map((w) => {
            const s = (w.scopes || "").split(",").map((x) => x.trim()).filter(Boolean);
            const files = s.includes("files:read") ? "có files:read" : "THIẾU files:read";
            return `• ${w.name}: ${files}${s.length ? ` (quyền: ${s.join(", ")})` : ""}`;
          })
          .join("\n")
      );
    })
  );

  // ---------- Telegram ----------

  const SEND = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
  const chatArg = z.string().optional().describe("Mã nhóm Telegram. Bỏ trống để gửi vào nhóm mặc định.");

  server.registerTool(
    "telegram_status",
    {
      description: "Xem bot Telegram chung của công ty: tên bot, đã kết nối chưa, nhóm của từng team, kênh chuyển tin và kênh report, hỏi đáp AI bật chưa.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    wrap(async () => {
      if (!findBotToken()) return text("Chưa có token bot Telegram trên Vercel (TELEGRAM_BOT_TOKEN).");
      const me = await getMe();
      const hook = await tgApi("getWebhookInfo");
      const cfg = telegramConfig();
      return text(
        [
          `Bot: @${me.username} (${me.first_name})`,
          `Webhook: ${hook.url || "chưa đặt (mở /api/telegram một lần để đặt)"}${hook.last_error_message ? ` · lỗi gần nhất: ${hook.last_error_message}` : ""}`,
          `Nhóm quản trị: ${cfg.adminChats.join(", ") || "chưa có"} (mặc định khi gửi: ${cfg.defaultChat || "-"})`,
          ...cfg.teams.map(
            (t) =>
              `${t.name} (${t.workspaces.join(", ")}): nhóm ${t.chats.join(", ") || "chưa có"} · chuyển tin ${t.forward.map((c) => "#" + c).join(", ") || "-"} · report ${t.reports.map((c) => "#" + c).join(", ") || "-"}`
          ),
          `Hỏi đáp AI: ${assistantEnabled() ? `bật (${assistantModel()})` : "chưa bật"}`,
        ].join("\n")
      );
    })
  );

  server.registerTool(
    "telegram_send_message",
    {
      description:
        "Gửi tin nhắn chữ (không định dạng) vào nhóm Telegram của Hub. Chỉ gửi nội dung người dùng đã duyệt.",
      inputSchema: { text: z.string().min(1).max(20000), chat: chatArg },
      annotations: SEND,
    },
    wrap(async ({ text: body, chat }) => {
      const id = resolveChat(chat ?? telegramConfig().reportChat);
      const sent = await sendText(id, body);
      return text(`Đã gửi ${sent.length} tin vào Telegram (nhóm ${id}).`);
    })
  );

  server.registerTool(
    "telegram_send_slack_file",
    {
      description:
        "Chuyển một tệp Slack (id F..., ví dụ PDF Hub report) vào nhóm Telegram của Hub. Chỉ gửi khi người dùng đã duyệt.",
      inputSchema: {
        workspace: z.string().describe("Tên workspace, ví dụ usf-hub"),
        file_id: z.string(),
        caption: z.string().max(1000).optional(),
        chat: chatArg,
      },
      annotations: SEND,
    },
    wrap(async ({ workspace, file_id, caption, chat }) => {
      const id = resolveChat(chat ?? telegramConfig().reportChat);
      const ws = await findWorkspace(workspace);
      const f = await fileInfo(ws, String(file_id).replace(/[^A-Za-z0-9]/g, ""));
      if (f.size && f.size > 20_000_000) return fail("Tệp quá 20 MB, Telegram không nhận qua bot.");
      const file = await downloadSlackFile(ws, f);
      const cap = caption || f.title || f.name;
      if ((f.mimetype || "").startsWith("image/") && file.buf.length < 10_000_000) await sendPhoto(id, file, cap);
      else await sendDocument(id, file, cap);
      return text(`Đã gửi tệp ${f.name} vào Telegram (nhóm ${id}).`);
    })
  );

  const item = z.object({
    title: z.string(),
    value: z.string().optional().describe("Số bên phải, ví dụ 850.000đ"),
    lines: z.array(z.string()).optional().describe("Các dòng mô tả bên dưới"),
    bold: z.boolean().optional(),
    muted_lines: z.boolean().optional().describe("Dòng mô tả màu xám"),
  });

  server.registerTool(
    "telegram_send_report_pdf",
    {
      description:
        "Tạo PDF report khổ điện thoại theo mẫu USofa Hub (logo, ô số lớn, các mục) rồi gửi vào nhóm Telegram, kèm tin nhắn chữ nếu có. Dùng cho report ngày/tuần sau khi người dùng đã duyệt nội dung. dry_run=true để chỉ tạo PDF và trả về xem trước, không gửi.",
      inputSchema: {
        filename: z.string().describe("Tên tệp, ví dụ 2026.12.14 Hub report mobile.pdf"),
        header_title: z.string().describe("Dòng phải trên cùng, ví dụ Báo cáo Hub · Ngày"),
        header_sub: z.string().optional(),
        kicker: z.string().optional().describe("Dòng đỏ nhỏ trên tiêu đề, ví dụ BÁO CÁO NGÀY"),
        title: z.string(),
        subtitle: z.string().optional(),
        stats: z.array(z.object({ value: z.string(), label: z.string() })).max(8).optional(),
        note: z.string().optional(),
        sections: z
          .array(
            z.object({
              heading: z.string(),
              text: z.string().optional(),
              bullets: z.array(z.string()).optional(),
              items: z.array(item).optional(),
            })
          )
          .optional(),
        footer: z.string().optional().describe("Mặc định Sale & Marketing"),
        message: z.string().max(4000).optional().describe("Tin nhắn chữ gửi trước PDF"),
        chat: chatArg,
        dry_run: z.boolean().default(false),
      },
      annotations: SEND,
    },
    wrap(async (args) => {
      const buf = await renderReportPdf(args);
      const filename = /\.pdf$/i.test(args.filename) ? args.filename : `${args.filename}.pdf`;
      if (args.dry_run) {
        return {
          content: [
            { type: "text", text: `PDF xem trước: ${filename} (${Math.round(buf.length / 1024)} KB). Chưa gửi.` },
            { type: "resource", resource: { uri: `usf://reports/${encodeURIComponent(filename)}`, mimeType: "application/pdf", blob: buf.toString("base64") } },
          ],
        };
      }
      const id = resolveChat(args.chat ?? telegramConfig().reportChat);
      if (args.message) await sendText(id, args.message);
      await sendDocument(id, { buf, filename, mime: "application/pdf" }, args.title);
      return text(`Đã gửi ${filename} vào Telegram (nhóm ${id}).`);
    })
  );
}
