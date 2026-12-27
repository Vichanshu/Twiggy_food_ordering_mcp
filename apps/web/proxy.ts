// Gives every API and MCP request one id, which both services log, so a problem
// reported by a user can be followed from the web app into the AI service.
import { NextResponse, type NextRequest } from "next/server";

// A caller's own id is kept only if it cannot forge a log line.
const SAFE_ID = /^[A-Za-z0-9-]{8,64}$/;

export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  const given = headers.get("x-request-id") ?? "";
  const id = SAFE_ID.test(given) ? given : crypto.randomUUID();
  headers.set("x-request-id", id);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("x-request-id", id);
  return response;
}

export const config = { matcher: ["/api/:path*", "/mcp"] };
