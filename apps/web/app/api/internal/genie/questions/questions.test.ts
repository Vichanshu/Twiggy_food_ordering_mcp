import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { POST as signup } from "@/app/api/auth/signup/route";
import { POST as addToCart } from "@/app/api/cart/items/route";
import { POST as chat } from "@/app/api/chat/route";
import { POST as allowAllergens } from "@/app/api/internal/genie/allow-allergens/route";
import { POST as allowNonveg } from "@/app/api/internal/genie/allow-nonveg/route";
import { GET as blockedDishes } from "@/app/api/internal/genie/blocked-dishes/route";
import { GET as context } from "@/app/api/internal/genie/context/route";
import { GET as getConversation } from "@/app/api/conversations/[id]/route";
import { POST as newConversation } from "@/app/api/conversations/route";
import { POST as close } from "@/app/api/internal/genie/questions/close/route";
import { POST as open } from "@/app/api/internal/genie/questions/route";
import { POST as approve } from "@/app/api/internal/orders/approve/route";
import { POST as consent } from "@/app/api/internal/orders/consent/route";
import { POST as preview } from "@/app/api/orders/preview/route";
import { POST as place } from "@/app/api/orders/route";
import type { PrismaClient } from "@/generated/prisma/client";
import { newToken } from "@/lib/auth/tokens";
import { conversationDetailResponse } from "@/lib/contracts/chat";
import { resetRateLimits } from "@/lib/rate-limit";
import { createTestDatabase, testServerUrl } from "@/lib/test-database";

const ORIGIN = "http://localhost:3000";
const KEY = "test-service-key";

describe.skipIf(!testServerUrl)("approval questions", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: PrismaClient;

  beforeAll(async () => {
    // .env may name a real database. The routes must only ever see the test one.
    vi.stubEnv("DATABASE_URL", "");
    database = await createTestDatabase();
    db = database.db;
    vi.stubEnv("DATABASE_URL", database.url);
    vi.stubEnv("INTERNAL_SERVICE_KEY", KEY);
    await db.restaurant.create({
      data: {
        id: "R1",
        city: "Pune",
        is_open: true,
        name: "Kitchen",
        cuisine: "x",
        description: "x",
        lat: 18.5,
        lng: 73.8,
        rating: 4,
        open_hours: "00:00-23:59",
        price_band: 1,
      },
    });
    await db.dish.create({
      data: {
        id: "DOSA",
        restaurant_id: "R1",
        name: "Dosa",
        price: 100,
        veg_type: "veg",
        allergens: [],
        jain_friendly: false,
        prep_minutes: 10,
        spice_level: 1,
        rating: 4,
      },
    });
  }, 180_000);

  afterAll(async () => {
    await database?.drop();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    resetRateLimits();
    vi.stubGlobal("fetch", async () => new Response('data: {"type": "done"}\n\n'));
  });

  const browser = (path: string, cookie: string, body?: unknown) =>
    new Request(`${ORIGIN}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { cookie, origin: ORIGIN, host: "localhost:3000" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const internal = (path: string, token: string, body: unknown = {}, key = KEY) =>
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "x-service-key": key },
      body: JSON.stringify(body),
    });

  let users = 0;
  async function newUser() {
    const response = await signup(
      browser("/api/auth/signup", "", {
        email: `asker${(users += 1)}@example.com`,
        password: "correct horse",
        name: "Asha",
        city: "Pune",
        diet: "veg",
      }),
    );
    const { user } = await response.json();
    return { id: user.id as string, cookie: response.headers.get("set-cookie")!.split(";")[0] };
  }

  async function genieChat(user: { id: string; cookie: string }) {
    const response = await newConversation(browser("/api/conversations", user.cookie, {}));
    const id = (await response.json()).id as string;
    const { token, row } = newToken("genie", id);
    await db.authToken.create({ data: { ...row, user_id: user.id } });
    return { id, token };
  }

  /** A user with a dosa in the cart and a preview made in one chat. */
  async function previewed() {
    const user = await newUser();
    const mine = await genieChat(user);
    const added = await addToCart(internal("/api/cart/items", mine.token, { dish_id: "DOSA" }));
    expect(added.status).toBe(200);
    const made = await (await preview(internal("/api/orders/preview", mine.token))).json();
    return { user, ...mine, confirmation_id: made.confirmation_id as string };
  }

  const ask = (token: string, confirmation_id: string, key = KEY) =>
    open(
      internal(
        "/api/internal/genie/questions",
        token,
        { type: "confirmation", confirmation_id },
        key,
      ),
    );

  const press = (cookie: string, conversation_id: string, question_id: string, action = "confirm") =>
    chat(browser("/api/chat", cookie, { conversation_id, question_id, action }));

  const code = async (response: Response) => (await response.json()).code as string;

  const confirm = (token: string, confirmation_id: string) =>
    approve(internal("/api/internal/orders/approve", token, { confirmation_id }));

  const order = (token: string, confirmation_id: string) =>
    place(internal("/api/orders", token, { confirmation_id }));

  test("a question needs the service key and a Genie token of that chat", async () => {
    const mine = await previewed();
    const other = await genieChat(mine.user);
    const stranger = await genieChat(await newUser());
    const { token: mcp, row } = newToken("mcp");
    await db.authToken.create({ data: { ...row, user_id: mine.user.id } });

    expect((await ask(mine.token, mine.confirmation_id, "wrong")).status).toBe(403);
    expect((await ask(mcp, mine.confirmation_id)).status).toBe(403);
    for (const token of [other.token, stranger.token]) {
      expect(await code(await ask(token, mine.confirmation_id))).toBe("confirmation_invalid");
    }
    expect((await ask(mine.token, mine.confirmation_id)).status).toBe(201);
    expect((await close(internal("/x", mine.token, {}, "wrong"))).status).toBe(403);
  });

  test("only the open question of this chat can be pressed", async () => {
    const mine = await previewed();
    const other = await genieChat(mine.user);
    const asked = async () =>
      (await (await ask(mine.token, mine.confirmation_id)).json()).question_id as string;
    const first = await asked();
    const second = await asked();
    const { cookie } = mine.user;

    expect(await code(await press(cookie, mine.id, first))).toBe("question_closed");
    expect(await code(await press(cookie, other.id, second))).toBe("question_invalid");
    expect(await code(await press(cookie, mine.id, second, "consent"))).toBe("question_invalid");
    expect(await code(await press((await newUser()).cookie, mine.id, second))).toBe("not_found");
    expect((await press(cookie, mine.id, second)).status).toBe(200);

    await db.approvalQuestion.update({
      where: { id: second },
      data: { expires_at: new Date(Date.now() - 1000) },
    });
    expect(await code(await press(cookie, mine.id, second))).toBe("question_expired");

    await close(internal("/api/internal/genie/questions/close", mine.token));
    const third = await asked();
    // Any cart change closes the question, so the old button is dead.
    await addToCart(internal("/api/cart/items", mine.token, { dish_id: "DOSA" }));
    expect(await code(await press(cookie, mine.id, third))).toBe("question_closed");
  });

  test("a reloaded chat shows the open question without the confirmation id", async () => {
    const mine = await previewed();
    await ask(mine.token, mine.confirmation_id);
    vi.stubGlobal("fetch", async () => Response.json({ messages: [] }));

    const response = await getConversation(
      browser(`/api/conversations/${mine.id}`, mine.user.cookie),
      { params: Promise.resolve({ id: mine.id }) },
    );
    const text = await response.text();
    expect(text).not.toContain(mine.confirmation_id);
    const { pending } = conversationDetailResponse.parse(JSON.parse(text));
    expect(pending?.type).toBe("confirmation_required");
  });

  test("two confirmations at once make one approval and one order", async () => {
    const mine = await previewed();
    await ask(mine.token, mine.confirmation_id);

    const approvals = await Promise.all(
      [1, 2].map(() => confirm(mine.token, mine.confirmation_id)),
    );
    expect(approvals.map((r) => r.status).sort()).toEqual([201, 409]);
    const placed = await Promise.all([1, 2].map(() => order(mine.token, mine.confirmation_id)));
    expect(placed.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await db.order.count({ where: { user_id: mine.user.id } })).toBe(1);
  });

  test("a change between approval and placement places nothing", async () => {
    const mine = await previewed();
    await ask(mine.token, mine.confirmation_id);
    expect((await confirm(mine.token, mine.confirmation_id)).status).toBe(201);

    await addToCart(internal("/api/cart/items", mine.token, { dish_id: "DOSA" }));

    expect((await order(mine.token, mine.confirmation_id)).status).toBe(409);
    expect(await db.order.count({ where: { user_id: mine.user.id } })).toBe(0);
  });

  test("placement checks safety again, whatever was warned before", async () => {
    const mine = await previewed();
    await ask(mine.token, mine.confirmation_id);
    expect((await confirm(mine.token, mine.confirmation_id)).status).toBe(201);
    await db.profile.update({ where: { user_id: mine.user.id }, data: { allergens: ["dairy"] } });
    await db.dish.update({ where: { id: "DOSA" }, data: { allergens: ["dairy"] } });

    expect(await code(await order(mine.token, mine.confirmation_id))).toBe("allergen_conflict");
    expect(await db.order.count({ where: { user_id: mine.user.id } })).toBe(0);
    await db.dish.update({ where: { id: "DOSA" }, data: { allergens: [] } });
  });

  test("every internal endpoint refuses a caller without the service key", async () => {
    const user = await newUser();
    const genie = await genieChat(user);
    const mcp = newToken("mcp");
    await db.authToken.create({ data: { ...mcp.row, user_id: user.id } });
    const endpoints = [
      allowAllergens,
      allowNonveg,
      blockedDishes,
      context,
      open,
      close,
      consent,
      approve,
    ];

    for (const endpoint of endpoints) {
      const call = (headers: Record<string, string>) =>
        endpoint(new Request(`${ORIGIN}/api/internal`, { headers }));
      const bearer = { authorization: `Bearer ${genie.token}` };

      expect((await call({})).status).toBe(401);
      expect((await call({ cookie: user.cookie, "x-service-key": KEY })).status).toBe(401);
      expect((await call(bearer)).status).toBe(403);
      expect((await call({ ...bearer, "x-service-key": "wrong" })).status).toBe(403);
      // An assistant's own token is refused even with the key.
      const assistant = { authorization: `Bearer ${mcp.token}`, "x-service-key": KEY };
      expect((await call(assistant)).status).toBe(403);
    }
  });
});
