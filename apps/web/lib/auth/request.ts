// Who is calling. The browser cookie holds only session tokens, and the
// Authorization header only mcp and genie tokens; neither is accepted as the other.
import { createHash, timingSafeEqual } from "node:crypto";
import { apiError } from "@/lib/api";
import { findIdentity, type Identity, SESSION_SECONDS } from "@/lib/auth/tokens";
import { getDb } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";

const COOKIE = "session";
// Far above what an assistant needs, and low enough to stop a runaway loop.
export const TOKEN_REQUESTS_PER_MINUTE = 300;

export function sessionCookie(token: string, maxAge = SESSION_SECONDS): string {
  return `${COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

export const clearedSessionCookie = sessionCookie("", 0);

function readCookie(request: Request): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [name, value] = part.trim().split("=");
    if (name === COOKIE && value) return value;
  }
  return null;
}

/**
 * Refuses a request sent by another site. Browsers add Origin to every POST and
 * PATCH, so a missing one is refused too.
 */
export function requireSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  // A proxy that ends TLS says which scheme the browser used.
  const scheme =
    request.headers.get("x-forwarded-proto")?.split(",")[0].trim() ??
    new URL(request.url).protocol.slice(0, -1);
  if (origin === `${scheme}://${request.headers.get("host")}`) return;
  throw apiError("forbidden", "Cross-origin request refused");
}

const unauthorized = () => apiError("unauthorized", "Sign in or send a valid token");

/** For endpoints that only a signed-in browser may use. */
export async function requireSession(request: Request): Promise<Identity> {
  if (request.method !== "GET") requireSameOrigin(request);
  // A bearer request is never rescued by a cookie sent along with it.
  if (request.headers.has("authorization")) throw unauthorized();
  const token = readCookie(request);
  const identity = token && (await findIdentity(getDb(), token, ["session"]));
  if (!identity) throw unauthorized();
  return identity;
}

/** For endpoints open to a browser or a bearer token. */
export async function requireUser(request: Request): Promise<Identity> {
  // A request that sends the header is judged by it alone, never by the cookie.
  if (!request.headers.has("authorization")) return requireSession(request);
  return requireToken(request);
}

/** For endpoints that take a bearer token only, never the browser cookie. */
export async function requireToken(request: Request): Promise<Identity> {
  const header = request.headers.get("authorization") ?? "";
  const token = /^Bearer (\S+)$/i.exec(header)?.[1];
  const identity = token && (await findIdentity(getDb(), token, ["mcp", "genie"]));
  if (!identity) throw unauthorized();
  // Covers MCP tool calls, which all come through here. The MCP server's own
  // "who is this" check is not counted: a refusal there would look like a crash.
  if (new URL(request.url).pathname !== "/api/auth/me") {
    rateLimit(`api:${identity.userId}`, TOKEN_REQUESTS_PER_MINUTE, 1);
  }
  return identity;
}

// Hashed first so both sides have one length, which timingSafeEqual needs.
const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * For the endpoints that record what a person agreed to. They need a Genie token
 * and the key only our Python service holds. Without a configured key they are off.
 */
export async function requireGenieService(request: Request): Promise<Identity> {
  const identity = await requireToken(request);
  const expected = process.env.INTERNAL_SERVICE_KEY;
  const given = request.headers.get("x-service-key");
  if (
    identity.channel !== "genie" ||
    !expected ||
    !given ||
    !timingSafeEqual(digest(given), digest(expected))
  ) {
    throw apiError("forbidden", "Only the Genie service may call this");
  }
  return identity;
}
