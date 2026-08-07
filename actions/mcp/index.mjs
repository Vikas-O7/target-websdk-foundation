/**
 * Adobe App Builder / I/O Runtime action wrapper for target-websdk-foundation.
 *
 * Bridges Adobe I/O Runtime's params-in / object-out invocation model to
 * the existing Node HTTP handler in build/index-http.js. Same underlying
 * `handleHttpRequest` function serves the Vercel deploy AND the App
 * Builder deploy — the wrapper is small (~80 lines) and both platforms
 * share every line of business logic.
 *
 * Streaming caveat: Adobe I/O Runtime actions return a single response
 * object, not a persistent stream. The MCP Streamable HTTP transport
 * degrades to request/response (single JSON body). Standard tool calls
 * (tools/list, tools/call) work fine — those are single-message
 * request/response by design. Server-initiated streaming patterns
 * (progress notifications during long-running tools) do NOT work
 * through this transport shape. If you need streaming, use the Vercel
 * deploy.
 *
 * URL shape after `aio app deploy`:
 *   https://adobeioruntime.net/api/v1/web/{namespace}/target-websdk-foundation/mcp
 *
 * Point CX Coworker at that URL (append /health for the banner check).
 */

import { handleHttpRequest } from "../../build/index-http.js";

/**
 * Duck-typed Node `IncomingMessage` shape built from an I/O Runtime
 * params object. Only the fields `handleHttpRequest` actually reads are
 * populated — url, method, headers.
 */
function buildRequest(params) {
  const rawHeaders = params.__ow_headers || {};
  const headers = {};
  for (const [k, v] of Object.entries(rawHeaders)) {
    headers[String(k).toLowerCase()] = String(v);
  }
  const method = String(params.__ow_method || "get").toUpperCase();
  // Path routing: /health is a GET; /mcp is a POST. Everything routes
  // through this single action, so we synthesize the URL from either
  // __ow_path or fall back to the invocation shape.
  const path = params.__ow_path || "";
  const url = path.startsWith("/") ? path : `/${path}`;
  return {
    url: url || "/mcp",
    method,
    headers,
    // Some Node consumers listen on the request stream; MCP's transport
    // reads the body from the third `handleHttpRequest` argument, so
    // this is a no-op stub.
    on() {},
  };
}

/**
 * Parse the incoming body. I/O Runtime auto-decodes content-type:
 *   • application/json → params.__ow_body may already be an object
 *   • text/* / other  → params.__ow_body is a string
 * We tolerate both.
 */
function parseBody(params) {
  const raw = params.__ow_body;
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return raw;
  }
}

/**
 * Duck-typed Node `ServerResponse`. Captures every write and returns
 * a single body string at the end — matches the shape App Builder
 * expects an action to return.
 */
class ActionResponse {
  constructor() {
    this.statusCode = 200;
    this.headers = {};
    this.headersSent = false;
    this._chunks = [];
  }
  setHeader(name, value) {
    this.headers[String(name).toLowerCase()] = String(value);
  }
  getHeader(name) {
    return this.headers[String(name).toLowerCase()];
  }
  writeHead(status, headers) {
    this.statusCode = status;
    if (headers && typeof headers === "object") {
      for (const [k, v] of Object.entries(headers)) {
        this.headers[String(k).toLowerCase()] = String(v);
      }
    }
    this.headersSent = true;
  }
  write(chunk) {
    if (chunk !== undefined && chunk !== null)
      this._chunks.push(String(chunk));
    return true;
  }
  end(chunk) {
    if (chunk !== undefined && chunk !== null)
      this._chunks.push(String(chunk));
    this.headersSent = true;
  }
  get body() {
    return this._chunks.join("");
  }
}

export async function main(params) {
  const req = buildRequest(params);
  const res = new ActionResponse();
  const body = parseBody(params);

  try {
    await handleHttpRequest(req, res, body);
  } catch (err) {
    const detail = err && err.message ? err.message : String(err);
    return {
      statusCode: 500,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ error: "internal_error", detail }),
    };
  }

  return {
    statusCode: res.statusCode,
    headers: res.headers,
    body: res.body,
  };
}
