import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { GET as me } from "@/app/api/auth/me/route";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { POST as signup } from "@/app/api/auth/signup/route";
import { POST as createToken } from "@/app/api/auth/tokens/route";
import { POST as revokeTokens } from "@/app/api/auth/tokens/revoke/route";
import { GET as getProfile, PATCH as patchProfile } from "@/app/api/profile/route";
import type { PrismaClient } from "@/generated/prisma/client";
import { TOKEN_REQUESTS_PER_MINUTE } from "@/lib/auth/request";
import { hashToken, newToken } from "@/lib/auth/tokens";
import { meResponse, profileResponse, userResponse } from "@/lib/contracts/auth";
import { resetRateLimits } from "@/lib/rate-limit";
import { createTestDatabase, testServerUrl } from "@/lib/test-database";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "a-long-password";

type Options = {
  body?: unknown;
  cookie?: string;
  bearer?: string;
  origin?: string | null;
  ip?: string;
};

function call(handler: (request: Request) => Promise<Response>, method: string, options: Options = {}) {
  const { body, cookie, bearer, origin = ORIGIN, ip } = options;
  const headers = new Headers({ host: "localhost:3000" });
  if (origin) headers.set("origin", origin);
  if (cookie) headers.set("cookie", cookie);
  if (bearer !== undefined) headers.set("authorization", `Bearer ${bearer}`);
  if (ip) headers.set("x-forwarded-for", ip);
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return handler(new Request(`${ORIGIN}/api`, { method, headers, body: text }));
}

const cookieOf = (response: Response) => response.headers.get("set-cookie")!.split(";")[0];
const codeOf = async (response: Response) => (await response.json()).code;

describe.skipIf(!testServerUrl)("authentication and profiles", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: PrismaClient;

  beforeAll(async () => {
    // .env may name a real database. The routes must only ever see the test one.
    vi.stubEnv("DATABASE_URL", "");
    database = await createTestDatabase();
    db = database.db;
    vi.stubEnv("DATABASE_URL", database.url);

    for (const [id, city, lat, lng] of [
      ["R1", "Pune", 18.52, 73.85],
      ["R2", "Mumbai", 19.07, 72.87],
    ] as const) {
      await db.restaurant.create({
        data: {
          id, city, lat, lng, name: id, cuisine: "x", description: "x",
          rating: 4, open_hours: "00:00-23:59", is_open: true, price_band: 1,
        },
      });
    }
  }, 180_000);

  afterAll(async () => {
    await database?.drop();
  });

  beforeEach(() => resetRateLimits());

  let users = 0;

  /** A new signed-in account, with the cookie a browser would hold. */
  async function account(extra: object = {}) {
    const email = `user${++users}@example.com`;
    const body = { email, password: PASSWORD, name: "Asha", city: "Pune", diet: "veg", ...extra };
    const response = await call(signup, "POST", { body });
    expect(response.status).toBe(201);
    const { user } = userResponse.parse(await response.json());
    return { email, id: user.id, cookie: cookieOf(response), response };
  }

  async function mcpToken(cookie: string): Promise<string> {
    const response = await call(createToken, "POST", { cookie });
    expect(response.status).toBe(201);
    return (await response.json()).token;
  }

  async function genieToken(userId: string) {
    const conversation = await db.conversation.create({ data: { user_id: userId } });
    const { token, row } = newToken("genie", conversation.id);
    await db.authToken.create({ data: { user_id: userId, ...row } });
    return { token, conversationId: conversation.id };
  }

  const readProfile = async (options: Options) =>
    profileResponse.parse(await (await call(getProfile, "GET", options)).json());

  describe("signup and login", () => {
    test("stores only a hash of the password and of the session token", async () => {
      const { id, cookie, response } = await account({ allergens: ["Peanuts", "milk"] });
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("set-cookie")).toMatch(
        /^session=tw_[\w-]{43}; Path=\/; Max-Age=604800; HttpOnly; Secure; SameSite=Lax$/,
      );

      const user = await db.user.findUniqueOrThrow({
        where: { id },
        include: { auth_tokens: true, profile: true },
      });
      expect(user.password_hash).not.toContain(PASSWORD);
      const token = cookie.slice("session=".length);
      expect(user.auth_tokens.map((row) => row.token_hash)).toEqual([hashToken(token)]);
      expect(JSON.stringify(user)).not.toContain(token);
      expect(user.profile).toMatchObject({
        city: "Pune", diet: "veg", allergens: ["peanut", "dairy"], budget: 500, version: 1,
      });
    });

    test("normalises the words and treats email case as one account", async () => {
      const { email, cookie } = await account({ city: "poona", diet: "Vegetarian" });
      expect(await readProfile({ cookie })).toMatchObject({ city: "Pune", diet: "veg", allergens: [] });

      const body = { email: email.toUpperCase(), password: PASSWORD, name: "B", city: "Pune", diet: "veg" };
      const again = await call(signup, "POST", { body });
      expect(again.status).toBe(409);
      expect(await codeOf(again)).toBe("email_taken");
    });

    test.each([
      { allergens: ["sesame"] },
      { diet: "keto" },
      { city: "Kolkata" },
      { password: "short" },
      { user_id: "someone" },
    ])("creates nothing for %o", async (extra) => {
      const before = await db.user.count();
      const body = { email: "new@example.com", password: PASSWORD, name: "A", city: "Pune", diet: "veg", ...extra };
      const response = await call(signup, "POST", { body });
      expect(response.status).toBe(422);
      expect(await db.user.count()).toBe(before);
    });

    test("refuses a body that is not JSON", async () => {
      const response = await call(login, "POST", { body: "{" });
      expect(await codeOf(response)).toBe("validation_error");
    });

    test("signs in, and answers the same for a wrong password or unknown email", async () => {
      const { email, id } = await account();
      const good = await call(login, "POST", { body: { email, password: PASSWORD } });
      expect(good.status).toBe(200);
      const who = await call(me, "GET", { cookie: cookieOf(good) });
      expect(meResponse.parse(await who.json())).toMatchObject({ user: { id }, channel: "session" });

      const wrong = await call(login, "POST", { body: { email, password: "not-the-password" } });
      const unknown = await call(login, "POST", { body: { email: "no@example.com", password: PASSWORD } });
      expect([wrong.status, unknown.status]).toEqual([401, 401]);
      expect(await wrong.json()).toEqual(await unknown.json());
      expect(wrong.headers.get("set-cookie")).toBeNull();
    });
  });

  describe("rejected tokens", () => {
    test("no credentials, unknown and malformed tokens", async () => {
      const { cookie } = await account();
      const tries: Options[] = [
        {},
        { cookie: "session=tw_unknown" },
        { bearer: "tw_unknown" },
        { bearer: "" },
        // A bad header is never rescued by a good cookie.
        { bearer: "tw_unknown", cookie },
      ];
      for (const options of tries) {
        const response = await call(me, "GET", options);
        expect(response.status, JSON.stringify(options)).toBe(401);
      }
    });

    test("expired tokens", async () => {
      const { id, cookie } = await account();
      const genie = await genieToken(id);
      await db.authToken.updateMany({ where: { user_id: id }, data: { expires_at: new Date() } });
      expect((await call(me, "GET", { cookie })).status).toBe(401);
      expect((await call(me, "GET", { bearer: genie.token })).status).toBe(401);
    });

    test("logout ends that session and clears the cookie", async () => {
      const { cookie } = await account();
      const response = await call(logout, "POST", { cookie });
      expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
      expect((await call(me, "GET", { cookie })).status).toBe(401);
    });

    test("revoking ends all of the user's MCP tokens and nothing else", async () => {
      const asha = await account();
      const ravi = await account();
      const first = await mcpToken(asha.cookie);
      const second = await mcpToken(asha.cookie);
      const other = await mcpToken(ravi.cookie);

      expect((await call(revokeTokens, "POST", { cookie: asha.cookie })).status).toBe(200);
      for (const token of [first, second]) {
        expect((await call(me, "GET", { bearer: token })).status).toBe(401);
      }
      expect((await call(me, "GET", { bearer: other })).status).toBe(200);
      expect((await call(me, "GET", { cookie: asha.cookie })).status).toBe(200);
    });
  });

  describe("channels stay separate", () => {
    test("an MCP token never expires and reads the profile", async () => {
      const { cookie } = await account();
      const token = await mcpToken(cookie);
      const row = await db.authToken.findUniqueOrThrow({ where: { token_hash: hashToken(token) } });
      expect(row).toMatchObject({ channel: "mcp", expires_at: null, conversation_id: null });
      expect((await call(getProfile, "GET", { bearer: token })).status).toBe(200);
    });

    test("a Genie token lasts 15 minutes and belongs to one conversation", async () => {
      const { id } = await account();
      const { token, conversationId } = await genieToken(id);
      const row = await db.authToken.findUniqueOrThrow({ where: { token_hash: hashToken(token) } });
      expect(row.conversation_id).toBe(conversationId);
      const minutes = (row.expires_at!.getTime() - row.created_at.getTime()) / 60_000;
      expect(minutes).toBeCloseTo(15, 0);
      const who = await call(me, "GET", { bearer: token });
      expect((await who.json()).channel).toBe("genie");
    });

    test("a session token is not a bearer token, and a bearer token is not a cookie", async () => {
      const { id, cookie } = await account();
      const session = cookie.slice("session=".length);
      expect((await call(me, "GET", { bearer: session })).status).toBe(401);
      for (const token of [await mcpToken(cookie), (await genieToken(id)).token]) {
        expect((await call(me, "GET", { cookie: `session=${token}` })).status).toBe(401);
      }
    });

    test("a bearer header is refused on browser-only endpoints, even with a cookie", async () => {
      const { cookie } = await account();
      const bearer = await mcpToken(cookie);
      for (const handler of [createToken, revokeTokens, logout]) {
        expect((await call(handler, "POST", { bearer, cookie })).status).toBe(401);
      }
      expect((await call(me, "GET", { cookie })).status).toBe(200);
    });

    test("bearer tokens cannot use browser-only endpoints", async () => {
      const { id, cookie } = await account();
      for (const bearer of [await mcpToken(cookie), (await genieToken(id)).token]) {
        for (const handler of [createToken, revokeTokens, logout]) {
          expect((await call(handler, "POST", { bearer })).status).toBe(401);
        }
        const change = await call(patchProfile, "PATCH", { bearer, body: { allergens: [] } });
        expect(change.status).toBe(401);
      }
    });
  });

  describe("origin checks", () => {
    test("the scheme must match too, as the proxy reports it", async () => {
      const { cookie } = await account();
      const other = await call(createToken, "POST", { cookie, origin: "https://localhost:3000" });
      expect(other.status).toBe(403);
      const headers = { host: "shop.example", origin: "https://shop.example", cookie };
      const behindProxy = new Request("http://internal/api", {
        method: "POST",
        headers: { ...headers, "x-forwarded-proto": "https" },
      });
      expect((await createToken(behindProxy)).status).toBe(201);
    });

    test.each([null, "http://evil.example", "null"])("origin %s is refused", async (origin) => {
      const { email, cookie } = await account();
      const attempts = [
        call(signup, "POST", { origin, body: {} }),
        call(login, "POST", { origin, body: { email, password: PASSWORD } }),
        call(logout, "POST", { origin, cookie }),
        call(createToken, "POST", { origin, cookie }),
        call(revokeTokens, "POST", { origin, cookie }),
        call(patchProfile, "PATCH", { origin, cookie, body: { budget: 1 } }),
      ];
      for (const response of await Promise.all(attempts)) {
        expect(response.status).toBe(403);
      }
      // Nothing happened: still signed in, profile unchanged.
      expect(await readProfile({ cookie })).toMatchObject({ budget: 500, version: 1 });
    });
  });

  describe("rate limits", () => {
    test("login stops after ten tries for one account, even from new addresses", async () => {
      const { email } = await account();
      for (let attempt = 1; attempt <= 10; attempt++) {
        const body = { email, password: "not-the-password" };
        await call(login, "POST", { body, ip: `10.0.0.${attempt}` });
      }
      const response = await call(login, "POST", { body: { email, password: PASSWORD }, ip: "10.0.1.1" });
      expect(response.status).toBe(429);
      expect(await codeOf(response)).toBe("rate_limited");
    });

    test("signup and token creation are limited", async () => {
      const { cookie } = await account();
      resetRateLimits();
      for (let attempt = 1; attempt <= 10; attempt++) {
        await call(signup, "POST", { body: {}, ip: "10.0.0.1" });
        await mcpToken(cookie);
      }
      expect((await call(signup, "POST", { body: {}, ip: "10.0.0.1" })).status).toBe(429);
      expect((await call(createToken, "POST", { cookie })).status).toBe(429);
    });
  });

  describe("profile", () => {
    test("one user can neither read nor change another's", async () => {
      const asha = await account({ allergens: ["peanut"] });
      const ravi = await account({ city: "Mumbai", diet: "nonveg" });
      const raviToken = await mcpToken(ravi.cookie);

      expect(await readProfile({ bearer: raviToken })).toMatchObject({ city: "Mumbai", allergens: [] });
      await call(patchProfile, "PATCH", { cookie: ravi.cookie, body: { budget: 900 } });
      expect(await readProfile({ cookie: asha.cookie })).toMatchObject({
        city: "Pune", allergens: ["peanut"], budget: 500, version: 1,
      });
      // There is no way to name another user.
      const named = await call(patchProfile, "PATCH", { cookie: ravi.cookie, body: { user_id: asha.id } });
      expect(named.status).toBe(422);
    });

    test("saves a change, raises the version and keeps the rest", async () => {
      const { cookie } = await account({ allergens: ["peanut"] });
      const response = await call(patchProfile, "PATCH", {
        cookie,
        body: { address: "1 MG Road", lat: 18.53, lng: 73.86, budget: 700 },
      });
      expect(await response.json()).toEqual({
        address: "1 MG Road", lat: 18.53, lng: 73.86, city: "Pune", diet: "veg",
        allergens: ["peanut"], budget: 700, version: 2,
      });
    });

    test("changing city drops the old address and coordinates", async () => {
      const { cookie } = await account();
      const place = { address: "1 MG Road", lat: 18.53, lng: 73.86 };
      await call(patchProfile, "PATCH", { cookie, body: place });
      await call(patchProfile, "PATCH", { cookie, body: { city: "Bombay" } });
      expect(await readProfile({ cookie })).toMatchObject({
        city: "Mumbai", address: null, lat: null, lng: null, version: 3,
      });
    });

    test.each([
      { lat: 19.07, lng: 72.87 },
      { lat: 18.53 },
      { allergens: ["sesame"] },
      { city: "Kolkata" },
      { budget: 0 },
      { budget: 3_000_000_000 },
    ])("a refused change %o leaves the profile as it was", async (body) => {
      const { cookie } = await account();
      const response = await call(patchProfile, "PATCH", { cookie, body });
      expect(response.status).toBe(422);
      expect(await readProfile({ cookie })).toMatchObject({ lat: null, version: 1 });
    });

    test("an empty change does not raise the version", async () => {
      const { cookie } = await account();
      await call(patchProfile, "PATCH", { cookie, body: {} });
      expect((await readProfile({ cookie })).version).toBe(1);
    });

    test("a change voids this user's pending approvals and no one else's", async () => {
      const asha = await account();
      const ravi = await account();
      const later = new Date(Date.now() + 600_000);
      for (const { id } of [asha, ravi]) {
        const { conversationId } = await genieToken(id);
        const shared = {
          user_id: id, conversation_id: conversationId,
          cart_version: 1, profile_version: 1, total: 300, expires_at: later,
        };
        const confirmation = await db.orderConfirmation.create({
          data: { ...shared, channel: "genie", snapshot: {} },
        });
        await db.highValueConsent.create({ data: { ...shared, channel: "genie" } });
        await db.approvalQuestion.create({
          data: { ...shared, type: "confirmation", confirmation_id: confirmation.id },
        });
        await db.genieApproval.create({
          data: {
            user_id: id, conversation_id: conversationId,
            confirmation_id: confirmation.id, expires_at: later,
          },
        });
      }

      await call(patchProfile, "PATCH", { cookie: asha.cookie, body: { allergens: ["dairy"] } });

      for (const { id, voided } of [{ ...asha, voided: true }, { ...ravi, voided: false }]) {
        const where = { user_id: id };
        const rows = [
          await db.orderConfirmation.findFirstOrThrow({ where }),
          await db.highValueConsent.findFirstOrThrow({ where }),
          await db.genieApproval.findFirstOrThrow({ where }),
        ];
        for (const row of rows) expect(row.expires_at <= new Date()).toBe(voided);
        const question = await db.approvalQuestion.findFirstOrThrow({ where });
        expect(question.status).toBe(voided ? "closed" : "open");
      }
    });
  });

  test("one user's tokens are slowed down once they pass the limit", async () => {
    const bearerOf = async () => {
      const { cookie } = await account();
      const { token } = await (await call(createToken, "POST", { cookie })).json();
      return token as string;
    };
    const [busy, other] = [await bearerOf(), await bearerOf()];

    for (let count = 0; count < TOKEN_REQUESTS_PER_MINUTE; count += 1) {
      expect((await call(getProfile, "GET", { bearer: busy })).status).toBe(200);
    }
    const refused = await call(getProfile, "GET", { bearer: busy });
    expect(await codeOf(refused)).toBe("rate_limited");
    expect((await call(getProfile, "GET", { bearer: other })).status).toBe(200);
    // The MCP server still learns whose token it is, so the tool answers the refusal.
    const whoAmI = new Request(`${ORIGIN}/api/auth/me`, {
      headers: { authorization: `Bearer ${busy}` },
    });
    expect((await me(whoAmI)).status).toBe(200);
  });
});
