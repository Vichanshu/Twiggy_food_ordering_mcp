import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { GET as me } from "@/app/api/auth/me/route";
import { POST as evalToken } from "@/app/api/eval/token/route";
import { GET as getProfile } from "@/app/api/profile/route";
import type { PrismaClient } from "@/generated/prisma/client";
import { hashToken } from "@/lib/auth/tokens";
import { tokenResponse } from "@/lib/contracts/auth";
import { resetRateLimits } from "@/lib/rate-limit";
import { createTestDatabase, testServerUrl } from "@/lib/test-database";

// The request as the evaluator sends it: no Origin, cookie or key.
function create(body: unknown) {
  const request = new Request("http://localhost:3000/api/eval/token", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return evalToken(request);
}

const read = (handler: (request: Request) => Promise<Response>, token: string) =>
  handler(new Request("http://localhost:3000/api", { headers: { authorization: `Bearer ${token}` } }));

// The example from the brief.
const BRIEF = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 };

describe.skipIf(!testServerUrl)("evaluator token", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: PrismaClient;

  beforeAll(async () => {
    // .env may name a real database. The routes must only ever see the test one.
    vi.stubEnv("DATABASE_URL", "");
    database = await createTestDatabase();
    db = database.db;
    vi.stubEnv("DATABASE_URL", database.url);
  }, 180_000);

  afterAll(async () => {
    await database?.drop();
  });

  beforeEach(() => resetRateLimits());

  async function tokenFor(body: unknown): Promise<string> {
    const response = await create(body);
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toBeNull();
    // Strict: nothing but the token.
    return tokenResponse.parse(await response.json()).token;
  }

  test("returns a non-expiring MCP token for a new user with no account", async () => {
    const token = await tokenFor(BRIEF);
    const row = await db.authToken.findUniqueOrThrow({
      where: { token_hash: hashToken(token) },
      include: { user: { include: { profile: true } } },
    });
    expect(row).toMatchObject({ channel: "mcp", expires_at: null });
    expect(row.user).toMatchObject({ email: null, password_hash: null, name: null });
    expect(row.user.profile).toMatchObject({
      ...BRIEF, address: null, lat: null, lng: null, version: 1,
    });
  });

  test("each call makes its own user, and a token sees only that user", async () => {
    const first = await tokenFor(BRIEF);
    const second = await tokenFor({ diet: "nonveg", city: "Pune" });

    const ids = [];
    for (const token of [first, second]) {
      const who = await (await read(me, token)).json();
      expect(who.channel).toBe("mcp");
      ids.push(who.user.id);
    }
    expect(new Set(ids).size).toBe(2);
    expect(await (await read(getProfile, first)).json()).toMatchObject({ city: "Bengaluru", diet: "veg" });
    expect(await (await read(getProfile, second)).json()).toMatchObject({
      city: "Pune", diet: "nonveg", allergens: [], budget: 500,
    });
  });

  test("accepts a wrapped body and normalises the words", async () => {
    const token = await tokenFor({
      profile: { diet: "Vegetarian", city: "bangalore", allergens: ["Peanuts"] },
    });
    expect(await (await read(getProfile, token)).json()).toMatchObject({
      city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 500,
    });
  });

  test.each([
    { ...BRIEF, diet: "keto" },
    { ...BRIEF, city: "Kolkata" },
    { ...BRIEF, allergens: ["sesame"] },
    { ...BRIEF, budget: 0 },
    { ...BRIEF, budget: 3_000_000_000 },
    { ...BRIEF, allergen: ["peanut"] },
    { city: "Pune" },
    {},
  ])("creates nothing for %o", async (body) => {
    const before = await db.user.count();
    const response = await create(body);
    expect(response.status).toBe(422);
    expect((await response.json()).code).toBe("validation_error");
    expect(await db.user.count()).toBe(before);
  });

  test("is limited, but far above what a test run needs", async () => {
    for (let call = 1; call <= 300; call++) await create({});
    expect((await create(BRIEF)).status).toBe(429);
  });
});
