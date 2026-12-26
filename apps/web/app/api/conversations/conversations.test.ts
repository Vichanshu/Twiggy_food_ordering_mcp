import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { POST as signup } from "@/app/api/auth/signup/route";
import { POST as addToCart } from "@/app/api/cart/items/route";
import { POST as chat } from "@/app/api/chat/route";
import { GET as getConversation } from "@/app/api/conversations/[id]/route";
import { GET as list, POST as create } from "@/app/api/conversations/route";
import { POST as allowAllergens } from "@/app/api/internal/genie/allow-allergens/route";
import { POST as allowNonveg } from "@/app/api/internal/genie/allow-nonveg/route";
import { GET as blockedDishes } from "@/app/api/internal/genie/blocked-dishes/route";
import { GET as genieContext } from "@/app/api/internal/genie/context/route";
import { POST as previewOrder } from "@/app/api/orders/preview/route";
import type { PrismaClient } from "@/generated/prisma/client";
import { newToken } from "@/lib/auth/tokens";
import { conversationDetailResponse, genieContextResponse } from "@/lib/contracts/chat";
import { resetRateLimits } from "@/lib/rate-limit";
import { createTestDatabase, testServerUrl } from "@/lib/test-database";

const ORIGIN = "http://localhost:3000";
const KEY = "test-service-key";

describe.skipIf(!testServerUrl)("conversations and chat", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: PrismaClient;
  // What the Python service was asked, in place of a real one.
  const agent = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

  beforeAll(async () => {
    // .env may name a real database. The routes must only ever see the test one.
    vi.stubEnv("DATABASE_URL", "");
    database = await createTestDatabase();
    db = database.db;
    vi.stubEnv("DATABASE_URL", database.url);
    vi.stubEnv("INTERNAL_SERVICE_KEY", KEY);
    vi.stubEnv("AI_SERVICE_URL", "http://agent.test");
  }, 180_000);

  afterAll(async () => {
    await database?.drop();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    resetRateLimits();
    agent.mockReset();
    agent.mockImplementation(async () => new Response('data: {"type": "done"}\n\n'));
    vi.stubGlobal("fetch", agent);
  });

  afterEach(() => vi.unstubAllGlobals());

  function request(path: string, cookie: string, body?: unknown, origin = ORIGIN) {
    return new Request(`${ORIGIN}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { cookie, origin, host: "localhost:3000" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  let users = 0;
  async function newUser() {
    const response = await signup(
      request("/api/auth/signup", "", {
        email: `user${(users += 1)}@example.com`,
        password: "correct horse",
        name: "Asha",
        city: "Pune",
        diet: "veg",
      }),
    );
    const { user } = await response.json();
    return { id: user.id as string, cookie: response.headers.get("set-cookie")!.split(";")[0] };
  }

  async function newChat(cookie: string) {
    const response = await create(request("/api/conversations", cookie, {}));
    expect(response.status).toBe(201);
    return (await response.json()).id as string;
  }

  const open = (cookie: string, id: string) =>
    getConversation(request(`/api/conversations/${id}`, cookie), {
      params: Promise.resolve({ id }),
    });

  const say = (cookie: string, conversation_id: string, message = "a dosa") =>
    chat(request("/api/chat", cookie, { conversation_id, message }));

  const sentToken = () =>
    new Headers(agent.mock.calls.at(-1)![1].headers).get("authorization")!;

  test("each user lists only their own chats, newest first", async () => {
    const asha = await newUser();
    const ravi = await newUser();
    const first = await newChat(asha.cookie);
    const second = await newChat(asha.cookie);
    await newChat(ravi.cookie);

    const { conversations } = await (await list(request("/api/conversations", asha.cookie))).json();
    expect(conversations.map((c: { id: string }) => c.id)).toEqual([second, first]);
  });

  test("a message is streamed back and the key stays between the servers", async () => {
    const asha = await newUser();
    const id = await newChat(asha.cookie);

    const response = await say(asha.cookie, id);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(text).toBe('data: {"type": "done"}\n\n');

    const [url, init] = agent.mock.calls[0];
    expect(url).toBe("http://agent.test/agent/chat");
    expect(new Headers(init.headers).get("x-service-key")).toBe(KEY);
    expect(sentToken()).toMatch(/^Bearer tw_/);
    expect(text).not.toContain(KEY);
    const conversation = await db.conversation.findUniqueOrThrow({ where: { id } });
    expect(conversation.title).toBe("a dosa");

    // The token it was given names this user and this chat.
    const context = await genieContext(
      new Request(`${ORIGIN}/api/internal/genie/context`, {
        headers: { authorization: sentToken(), "x-service-key": KEY },
      }),
    );
    expect(genieContextResponse.parse(await context.json())).toEqual({
      user: { id: asha.id },
      conversation_id: id,
      allow_nonveg: false,
      allowed_allergens: [],
    });
  });

  test("another user's chat is not found and the agent is not called", async () => {
    const asha = await newUser();
    const ravi = await newUser();
    const id = await newChat(asha.cookie);

    expect((await say(ravi.cookie, id)).status).toBe(404);
    expect((await open(ravi.cookie, id)).status).toBe(404);
    expect((await open(ravi.cookie, "no-such-chat")).status).toBe(404);
    expect(agent).not.toHaveBeenCalled();
  });

  test("history comes from the agent", async () => {
    const asha = await newUser();
    const id = await newChat(asha.cookie);
    agent.mockImplementation(async () =>
      Response.json({ messages: [{ role: "user", content: "hello" }] }),
    );

    const response = await open(asha.cookie, id);
    const detail = conversationDetailResponse.parse(await response.json());
    expect(detail.messages).toEqual([{ role: "user", content: "hello" }]);
    expect(detail.pending).toBeNull();
    expect(agent.mock.calls[0][0]).toBe(`http://agent.test/agent/conversations/${id}`);
  });

  test("a browser must be signed in and on this site", async () => {
    const asha = await newUser();
    const id = await newChat(asha.cookie);
    const elsewhere = request(
      "/api/chat",
      asha.cookie,
      { conversation_id: id, message: "hi" },
      "https://evil.example",
    );

    expect((await chat(elsewhere)).status).toBe(403);
    expect((await say("", id)).status).toBe(401);
    expect(agent).not.toHaveBeenCalled();
  });

  test("button presses wait for issue 14", async () => {
    const asha = await newUser();
    const conversation_id = await newChat(asha.cookie);
    const response = await chat(
      request("/api/chat", asha.cookie, { conversation_id, action: "confirm", question_id: "q" }),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "question_invalid" });
    expect(agent).not.toHaveBeenCalled();
  });

  test.each([
    [429, 429, "rate_limited"],
    [403, 500, "internal_error"],
    [500, 500, "internal_error"],
  ])("an agent answering %i gives %i", async (from, status, code) => {
    const asha = await newUser();
    const id = await newChat(asha.cookie);
    agent.mockImplementation(async () => Response.json({ secret: KEY }, { status: from }));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await say(asha.cookie, id);
    expect(response.status).toBe(status);
    const body = await response.text();
    expect(body).toContain(code);
    expect(body).not.toContain(KEY);
  });

  test("messages are rate limited for each user", async () => {
    const asha = await newUser();
    const id = await newChat(asha.cookie);
    for (let count = 0; count < 20; count += 1) await say(asha.cookie, id);
    expect((await say(asha.cookie, id)).status).toBe(429);
  });

  test("the context endpoint refuses other tokens and callers without the key", async () => {
    const asha = await newUser();
    const id = await newChat(asha.cookie);
    const mcp = newToken("mcp");
    const genie = newToken("genie", id);
    await db.authToken.create({ data: { user_id: asha.id, ...mcp.row } });
    await db.authToken.create({ data: { user_id: asha.id, ...genie.row } });
    const ask = async (token: string, key: string) =>
      (
        await genieContext(
          new Request(`${ORIGIN}/api/internal/genie/context`, {
            headers: { authorization: `Bearer ${token}`, "x-service-key": key },
          }),
        )
      ).status;

    expect(await ask(mcp.token, KEY)).toBe(403);
    expect(await ask(genie.token, "wrong")).toBe(403);
    expect(await ask("nonsense", KEY)).toBe(401);
  });

  test("non-veg can be allowed for one chat, and allergies still apply", async () => {
    const asha = await newUser();
    const genieToken = async (chatId: string) => {
      await (await say(asha.cookie, chatId)).text();
      return sentToken();
    };
    const first = await genieToken(await newChat(asha.cookie));
    const second = await genieToken(await newChat(asha.cookie));
    const call = (path: string, authorization: string, body?: unknown) =>
      new Request(`${ORIGIN}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization, "x-service-key": KEY },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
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
    const dish = await db.dish.create({
      data: {
        id: "CHICKEN",
        restaurant_id: "R1",
        name: "Butter Chicken",
        price: 300,
        veg_type: "nonveg",
        allergens: ["dairy"],
        jain_friendly: false,
        prep_minutes: 20,
        spice_level: 1,
        rating: 4,
      },
    });
    const add = async (authorization: string, extra = {}) => {
      const body = { dish_id: dish.id, ...extra };
      const response = await addToCart(call("/api/cart/items", authorization, body));
      return { status: response.status, body: await response.json() };
    };
    const allow = (authorization: string) =>
      allowNonveg(call("/api/internal/genie/allow-nonveg", authorization, {}));

    // A limit saved on the cart would keep refusing, so allowing clears it.
    const refused = await add(first, { diet: "veg" });
    expect(refused.body.code).toBe("diet_conflict");

    const mine = await db.profile.findUniqueOrThrow({ where: { user_id: asha.id } });
    const { token, row } = newToken("mcp");
    await db.authToken.create({ data: { ...row, user_id: asha.id } });
    expect((await allow(`Bearer ${token}`)).status).toBe(403);
    expect((await allow(first)).status).toBe(200);

    const allergy = await add(first, { exclude_allergens: dish.allergens });
    expect(allergy.body.code).toBe("allergen_conflict");
    await db.cart.update({ where: { user_id: asha.id }, data: { excluded_allergens: [] } });

    expect((await add(second)).body.code).toBe("diet_conflict");
    expect((await add(`Bearer ${token}`)).body.code).toBe("diet_conflict");
    expect((await add(first)).status).toBe(200);
    const saved = await db.profile.findUniqueOrThrow({ where: { user_id: asha.id } });
    expect(saved.diet).toBe(mine.diet);

    // The shared cart is still refused where non-veg was not allowed.
    const preview = (authorization: string) =>
      previewOrder(call("/api/orders/preview", authorization, {}));
    expect((await (await preview(second)).json()).code).toBe("diet_conflict");
    expect((await preview(first)).status).toBe(200);
  });

  test("only the allergens named are allowed, only in that chat", async () => {
    const asha = await newUser();
    await db.profile.update({
      where: { user_id: asha.id },
      data: { allergens: ["dairy", "peanut"] },
    });
    const genieToken = async () => {
      await (await say(asha.cookie, await newChat(asha.cookie))).text();
      return sentToken();
    };
    const first = await genieToken();
    const second = await genieToken();
    const request = (path: string, authorization: string, body?: unknown) =>
      new Request(`${ORIGIN}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization, "x-service-key": KEY },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    await db.restaurant.create({
      data: {
        id: "R2",
        city: "Pune",
        is_open: true,
        name: "Dairy House",
        cuisine: "x",
        description: "x",
        lat: 18.5,
        lng: 73.8,
        rating: 4,
        open_hours: "00:00-23:59",
        price_band: 1,
      },
    });
    for (const [id, name, allergens] of [
      ["PANEER", "Paneer Tikka", ["dairy"]],
      ["SATAY", "Peanut Paneer", ["dairy", "peanut"]],
    ] as const) {
      await db.dish.create({
        data: {
          id,
          name,
          allergens: [...allergens],
          restaurant_id: "R2",
          price: 100,
          veg_type: "veg",
          jain_friendly: false,
          prep_minutes: 10,
          spice_level: 1,
          rating: 4,
        },
      });
    }
    const add = async (authorization: string, dish_id: string) => {
      const response = await addToCart(request("/api/cart/items", authorization, { dish_id }));
      return (await response.json()).code as string | undefined;
    };
    const look = async (authorization: string) => {
      const path = "/api/internal/genie/blocked-dishes?dish_name=paneer&exclude_allergens=milk";
      return (await blockedDishes(request(path, authorization))).json();
    };

    const before = await look(first);
    expect(before.blocked).toEqual(["dairy", "peanut"]);
    expect(before.dishes.map((d: { blocked_by: string[] }) => d.blocked_by)).toEqual([
      ["dairy"],
      ["dairy", "peanut"],
    ]);

    const allowed = await allowAllergens(
      request("/api/internal/genie/allow-allergens", first, {
        allergens: ["dairy"],
        exclude_allergens: ["milk", "egg"],
      }),
    );
    expect(await allowed.json()).toEqual({
      allowed_allergens: ["dairy"],
      exclude_allergens: ["egg"],
    });

    expect(await add(second, "PANEER")).toBe("allergen_conflict");
    expect(await add(first, "SATAY")).toBe("allergen_conflict");
    expect(await add(first, "PANEER")).toBeUndefined();
    const preview = await previewOrder(request("/api/orders/preview", first, {}));
    expect((await preview.json()).warnings).toContain(
      "Paneer Tikka contains dairy, which you allowed for this chat",
    );
    const profile = await db.profile.findUniqueOrThrow({ where: { user_id: asha.id } });
    expect(profile.allergens).toEqual(["dairy", "peanut"]);
  });
});

