// Who is calling. The browser cookie holds only session tokens, and the
// Authorization header only mcp and genie tokens; neither is accepted as the other.
import { apiError } from "@/lib/api";
import { findIdentity, type Identity, SESSION_SECONDS } from "@/lib/auth/tokens";
import { getDb } from "@/lib/db";

const COOKIE = "session";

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
  const header = request.headers.get("authorization");
  if (header === null) return requireSession(request);

  const token = /^Bearer (\S+)$/i.exec(header)?.[1];
  const identity = token && (await findIdentity(getDb(), token, ["mcp", "genie"]));
  if (!identity) throw unauthorized();
  return identity;
}
