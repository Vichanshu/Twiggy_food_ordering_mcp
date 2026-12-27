import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { POST as addItem } from "@/app/api/cart/items/route";
import { GET as getCart } from "@/app/api/cart/route";
import { POST as evalToken } from "@/app/api/eval/token/route";
import { POST as linkRoute } from "@/app/api/group/[id]/link/route";
import { GET as menuRoute } from "@/app/api/group/[id]/menu/route";
import { POST as itemRoute } from "@/app/api/group/[id]/items/route";
import { POST as placeRoute } from "@/app/api/group/[id]/place/route";
import { POST as previewRoute } from "@/app/api/group/[id]/preview/route";
import { DELETE as endRoute, GET as viewRoute } from "@/app/api/group/[id]/route";
import { POST as joinRoute } from "@/app/api/group/join/route";
import { POST as createRoute } from "@/app/api/group/route";
import { GET as listRoute, POST as placeOwn } from "@/app/api/orders/route";
import type { Allergen, Diet, PrismaClient } from "@/generated/prisma/client";
import { newToken } from "@/lib/auth/tokens";
import { groupMenuResponse, groupPreviewResponse, groupView } from "@/lib/contracts/group";
import { resetRateLimits } from "@/lib/rate-limit";
import { createTestDatabase, testServerUrl } from "@/lib/test-database";

type Headers = Record<string, string>;
type Person = { id: string; headers: Headers };

describe.skipIf(!testServerUrl)("group orders", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: PrismaClient;
  let count = 0;

  beforeAll(async () => {
    // .env may name a real database. The routes must only ever see the test one.
    vi.stubEnv("DATABASE_URL", "");
    database = await createTestDatabase();
    db = database.db;
    vi.stubEnv("DATABASE_URL", database.url);

    for (const id of ["R1", "R2"]) {
      await db.restaurant.create({
        data: {
          id,
          city: "Pune",
          is_open: true,
          name: `Kitchen ${id}`,
          cuisine: "x",
          description: "x",
          lat: 18.5,
          lng: 73.8,
          rating: 4,
          open_hours: "00:00-23:59",
          price_band: 1,
        },
      });
    }
    for (const [id, restaurant_id, price, veg_type, allergens] of [
      ["PLAIN", "R1", 100, "veg", []],
      ["PANEER", "R1", 200, "veg", ["dairy"]],
      ["CHICKEN", "R1", 300, "nonveg", []],
      ["FEAST", "R1", 1500, "veg", []],
      ["ELSEWHERE", "R2", 100, "veg", []],
    ] as const) {
      await db.dish.create({
        data: {
          id,
          price,
          restaurant_id,
          veg_type,
          jain_friendly: false,
          prep_minutes: 10,
          allergens: [...allergens],
          name: id,
          spice_level: 1,
          rating: 4,
        },
      });
    }
  }, 180_000);

  afterAll(async () => {
    await database?.drop();
  });

  beforeEach(() => resetRateLimits());

  async function person(diet: Diet = "veg", allergens: Allergen[] = []): Promise<Person> {
    count += 1;
    const { token, row } = newToken("session");
    const user = await db.user.create({
      data: {
        email: `p${count}@example.com`,
        password_hash: "x",
        name: `P${count}`,
        profile: { create: { city: "Pune", diet, allergens } },
        auth_tokens: { create: row },
      },
    });
    const headers = { origin: "http://localhost", host: "localhost", cookie: `session=${token}` };
    return { id: user.id, headers };
  }

  type Handler = (request: Request, context: never) => Promise<Response>;

  async function call(
    handler: Handler,
    who: { headers: Headers },
    { body, groupId = "", method = "POST", path = "" } = {} as {
      body?: object;
      groupId?: string;
      method?: string;
      path?: string;
    },
  ) {
    const request = new Request(`http://localhost/api${path}`, {
      method,
      headers: who.headers,
      body: body && JSON.stringify(body),
    });
    const context = { params: Promise.resolve({ id: groupId }) } as never;
    const response = await handler(request, context);
    return { http: response.status, ...(await response.json()) };
  }

  const fill = (who: Person, dish_id: string, quantity = 1) =>
    call(addItem, who, { body: { dish_id, quantity } });
  const set = (who: Person, groupId: string, dish_id: string, quantity = 1, member_id?: string) =>
    call(itemRoute, who, { groupId, body: { dish_id, quantity, member_id } });
  const preview = async (who: Person, groupId: string, body = {}) => {
    const { version } = (await view(who, groupId)) as unknown as { version: number };
    return call(previewRoute, who, { groupId, body: { version, ...body } });
  };
  const place = (who: Person, groupId: string, confirmation_id: string) =>
    call(placeRoute, who, { groupId, body: { confirmation_id } });
  const view = (who: Person, groupId: string) => call(viewRoute, who, { groupId, method: "GET" });
  const join = (who: Person, token: string) => call(joinRoute, who, { body: { token } });

  /** An owner with one plain dish in a new group, and friends who joined it. */
  async function group(...friends: Person[]) {
    const owner = await person();
    await fill(owner, "PLAIN");
    const made = await call(createRoute, owner);
    for (const friend of friends) await join(friend, made.token);
    return { owner, id: made.group_id as string, token: made.token as string };
  }

  test("the owner's cart moves into the group, leaving the personal cart empty", async () => {
    const { owner, id } = await group();

    const cart = await call(getCart, owner, { method: "GET" });
    expect(cart.items).toEqual([]);
    const { http, ...shown } = await view(owner, id);
    expect(http).toBe(200);
    expect(groupView.parse(shown).status).toBe("open");
    expect(shown.total).toBe(100);
  });

  test("each person is checked against their own profile only", async () => {
    const allergic = await person("veg", ["dairy"]);
    const meat = await person("nonveg");
    const { owner, id } = await group(allergic, meat);

    expect((await set(allergic, id, "PANEER")).code).toBe("allergen_conflict");
    expect((await set(allergic, id, "CHICKEN")).code).toBe("diet_conflict");
    expect((await set(meat, id, "CHICKEN")).http).toBe(200);
    // The friend's dairy allergy does not stop the owner, nor the friend's diet allow them meat.
    expect((await set(owner, id, "PANEER")).http).toBe(200);
    expect((await set(owner, id, "CHICKEN")).code).toBe("diet_conflict");
    expect((await set(meat, id, "ELSEWHERE")).code).toBe("different_restaurant");

    const menu = await call(menuRoute, allergic, { groupId: id, method: "GET" });
    const { http, ...body } = menu;
    expect(http).toBe(200);
    expect(groupMenuResponse.parse(body).dishes.map((dish) => dish.id)).toEqual(["FEAST", "PLAIN"]);

    const ready = await preview(owner, id);
    expect(ready).toMatchObject({ http: 200, total: 600 });
  });

  test("no preview of dishes the owner has not seen", async () => {
    const friend = await person();
    const { owner, id } = await group(friend);
    const seen = (await view(owner, id)) as unknown as { version: number };
    await set(friend, id, "PANEER");

    expect((await preview(owner, id, { version: seen.version })).code).toBe("cart_changed");
    expect((await preview(owner, id)).http).toBe(200);
  });

  test("friends add and remove only their own, and cannot order or manage", async () => {
    const friend = await person();
    const { owner, id } = await group(friend);
    await set(friend, id, "PANEER");

    expect((await set(friend, id, "PLAIN", 0, owner.id)).code).toBe("forbidden");
    expect((await preview(friend, id)).code).toBe("forbidden");
    expect((await place(friend, id, "anything")).code).toBe("forbidden");
    expect((await call(endRoute, friend, { groupId: id, method: "DELETE" })).code).toBe(
      "forbidden",
    );
    expect((await call(linkRoute, friend, { groupId: id })).code).toBe("forbidden");
    expect((await set(owner, id, "PANEER", 3, friend.id)).code).toBe("forbidden");
    expect((await set(owner, id, "PANEER", 0, friend.id)).total).toBe(100);

    const stranger = await person();
    expect((await view(stranger, id)).code).toBe("not_found");
    expect((await set(stranger, id, "PLAIN")).code).toBe("not_found");
    expect(JSON.stringify(await view(friend, id))).not.toMatch(/dairy"\]\},"diet|address/);
  });

  test("only a browser session can use a group, never an MCP token", async () => {
    const { id } = await group();
    const token = await call(evalToken, { headers: {} }, { body: { city: "Pune", diet: "veg" } });
    const headers = { authorization: `Bearer ${token.token}` };
    expect((await view({ id: "", headers }, id)).code).toBe("unauthorized");
  });

  test("any change, to the dishes or to a profile, voids the confirmation", async () => {
    const friend = await person();
    const { owner, id } = await group(friend);

    const first = await preview(owner, id);
    await set(friend, id, "PANEER");
    expect((await place(owner, id, first.confirmation_id)).code).toBe("cart_changed");

    const second = await preview(owner, id);
    await db.profile.update({
      where: { user_id: friend.id },
      data: { allergens: ["dairy"], version: { increment: 1 } },
    });
    // Refused because the dish is now unsafe for the one who added it.
    expect((await place(owner, id, second.confirmation_id)).code).toBe("allergen_conflict");
    expect((await preview(owner, id)).code).toBe("allergen_conflict");

    await set(friend, id, "PANEER", 0);
    const third = await preview(owner, id);
    await db.profile.update({
      where: { user_id: friend.id },
      data: { budget: 900, version: { increment: 1 } },
    });
    expect((await place(owner, id, third.confirmation_id)).code).toBe("cart_changed");
  });

  test("the owner places once, and the group then closes", async () => {
    const friend = await person("nonveg");
    const { owner, id, token } = await group(friend);
    await set(friend, id, "CHICKEN");
    await set(friend, id, "PLAIN");
    const ready = await preview(owner, id);
    const { http, ...body } = ready;
    expect(http).toBe(200);
    expect(groupPreviewResponse.parse(body).status).toBe("ready");

    const order = await place(owner, id, ready.confirmation_id);
    expect(order).toMatchObject({ status: "PLACED", total: 500 });
    // Both people's plain dish is one line of the order.
    expect(
      order.items.map((i: { dish_id: string; quantity: number }) => [i.dish_id, i.quantity]),
    ).toEqual([
      ["CHICKEN", 1],
      ["PLAIN", 2],
    ]);

    expect((await place(owner, id, ready.confirmation_id)).code).toBe("confirmation_used");
    expect((await set(friend, id, "PLAIN", 2)).code).toBe("forbidden");
    expect((await join(await person(), token)).code).toBe("not_found");
    expect((await view(friend, id)).http).toBe(200);
  });

  test("the personal order paths cannot use a group confirmation or see it as a habit", async () => {
    const { owner, id } = await group();
    const ready = await preview(owner, id);

    const mcp = newToken("mcp");
    await db.authToken.create({ data: { ...mcp.row, user_id: owner.id } });
    const headers = { authorization: `Bearer ${mcp.token}` };
    const refused = await call(
      placeOwn,
      { headers },
      {
        body: { confirmation_id: ready.confirmation_id },
      },
    );
    expect(refused.code).toBe("confirmation_invalid");

    await place(owner, id, ready.confirmation_id);
    const list = (path: string) => call(listRoute, owner, { method: "GET", path });
    expect((await list("/orders")).total).toBe(1);
    expect((await list("/orders?personal_only=true")).total).toBe(0);
  });

  test("a total above 2000 needs the owner to agree to that exact total", async () => {
    const { owner, id } = await group();
    await set(owner, id, "FEAST", 2);

    expect(await preview(owner, id)).toMatchObject({ status: "consent_required", total: 3100 });
    expect((await preview(owner, id, { acknowledged_total: 3000 })).code).toBe("total_changed");
    const ready = await preview(owner, id, { acknowledged_total: 3100 });
    expect((await place(owner, id, ready.confirmation_id)).total).toBe(3100);
  });

  test("the owner's stated limit holds for the whole group", async () => {
    const owner = await person();
    await call(addItem, owner, { body: { dish_id: "PLAIN", quantity: 1, max_total: 350 } });
    const made = await call(createRoute, owner);
    expect((await set(owner, made.group_id, "PANEER")).http).toBe(200);
    expect((await set(owner, made.group_id, "PANEER", 2)).code).toBe("budget_exceeded");
  });

  test("an invitation can be replaced, expires, and holds six people", async () => {
    const { owner, id, token } = await group();
    const fresh = await call(linkRoute, owner, { groupId: id });
    expect((await join(await person(), token)).code).toBe("not_found");
    for (let n = 0; n < 5; n += 1) expect((await join(await person(), fresh.token)).http).toBe(200);
    expect((await join(await person(), fresh.token)).code).toBe("forbidden");

    await db.groupOrder.update({ where: { id }, data: { expires_at: new Date() } });
    expect((await set(owner, id, "PLAIN", 2)).code).toBe("forbidden");
    expect((await preview(owner, id)).code).toBe("forbidden");
  });

  test("people adding at once are all counted", async () => {
    const friends = await Promise.all([person(), person(), person()]);
    const { owner, id } = await group(...friends);
    await Promise.all(friends.map((friend) => set(friend, id, "PLAIN")));
    expect((await view(owner, id)).total).toBe(400);
  });

  test("placing twice at once, or while a friend adds, never orders something unseen", async () => {
    const friend = await person();
    const { owner, id } = await group(friend);
    const ready = await preview(owner, id);

    const [first, second] = await Promise.all([
      place(owner, id, ready.confirmation_id),
      place(owner, id, ready.confirmation_id),
      set(friend, id, "PANEER"),
    ]);
    const orders = await db.order.findMany({ where: { user_id: owner.id } });
    // Either the order came first and holds what was seen, or the change did and nothing was placed.
    if (orders.length > 0) expect(orders).toMatchObject([{ total: 100 }]);
    else expect([first.code, second.code]).toEqual(["cart_changed", "cart_changed"]);
  });
});
