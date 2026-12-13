import { createHash, timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { SUPPORTED_PROTOCOL_VERSIONS, LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { registerTools } from "../lib/tools.js";

// Newer clients may send a protocol version this SDK doesn't know yet.
// The tools work the same, so answer with the newest version we support.
function normalizeProtocolHeader(request) {
  const v = request.headers.get("mcp-protocol-version");
  if (!v || SUPPORTED_PROTOCOL_VERSIONS.includes(v)) return request;
  const headers = new Headers(request.headers);
  headers.set("mcp-protocol-version", LATEST_PROTOCOL_VERSION);
  return new Request(request, { headers });
}

// Access key: the connector URL ends with ?key=...
// If USF_MCP_KEY is set in Vercel, that value is the key (use it to rotate).
// Otherwise the key that the connector already uses keeps working: only its
// SHA-256 is stored here, never the key itself.
const LEGACY_KEY_SHA256 = "082eb3605317dc8e0e5510bc31d01e362bfbc01ec8d85410f6b76cd12458f93c";

function sha256(s) {
  return createHash("sha256").update(s).digest();
}

function keyOk(request) {
  const url = new URL(request.url);
  const auth = request.headers.get("authorization") || "";
  const key =
    url.searchParams.get("key") ||
    request.headers.get("x-api-key") ||
    (auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "");
  if (!key) return false;
  const given = sha256(key);
  const expected = process.env.USF_MCP_KEY
    ? sha256(process.env.USF_MCP_KEY)
    : Buffer.from(LEGACY_KEY_SHA256, "hex");
  return timingSafeEqual(given, expected);
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function handle(request) {
  if (!keyOk(request)) {
    return json(401, { jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null });
  }
  if (request.method !== "POST") {
    return json(405, { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
  }
  const server = new McpServer({ name: "usf-slack", version: "2.0.0" });
  registerTools(server);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(normalizeProtocolHeader(request));
  } finally {
    // stateless: each request gets its own server
    setTimeout(() => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    }, 0);
  }
}

export async function POST(request) {
  return handle(request);
}

export async function GET(request) {
  return handle(request);
}

export async function DELETE(request) {
  return handle(request);
}
