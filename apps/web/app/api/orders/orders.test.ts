import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { POST as addItem } from "@/app/api/cart/items/route";
import { GET as getCart } from "@/app/api/cart/route";
import { POST as evalToken } from "@/app/api/eval/token/route";
import { POST as approve } from "@/app/api/internal/orders/approve/route";
import { POST as consent } from "@/app/api/internal/orders/consent/route";
import { POST as preview } from "@/app/api/orders/preview/route";
import { POST as place } from "@/app/api/orders/route";
import type { PrismaClient } from "@/generated/prisma/client";
import { hashToken, newToken } from "@/lib/auth/tokens";
import {
  approveResponse,
  cartResponse,
  consentResponse,
  orderResponse,
  previewResponse,
} from "@/lib/contracts/orders";
import { resetRateLimits } from "@/lib/rate-limit";
import { createTestDatabase, testServerUrl } from "@/lib/test-database";

const KEY = "test-service-key";
type Headers = Record<string, string>;
type Handler = (request: Request) => Promise<Response>;

describe.skipIf(!testServerUrl)("orders", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: PrismaClient;

  beforeAll(async () => {
    // .env may name a real database. The routes must only ever see the test one.
    vi.stubEnv("DATABASE_URL", "");
    database = await createTestDatabase();
    db = database.db;
    vi.stubEnv("DATABASE_URL", database.url);

    await db.restaurant.create({
      data: {
        id: "R1", city: "Pune", is_open: true, name: "Kitchen", cuisine: "x", description: "x",
        lat: 18.5, lng: 73.8, rating: 4, open_hours: "00:00-23:59", price_band: 1,
      },
    });
    for (const [id, price, allergens, prep_minutes] of [
      ["PLAIN", 100, [], 10],
      ["PANEER", 200, ["dairy"], 30],
    ] as const) {
      await db.dish.create({
        data: {
          id, price, prep_minutes, restaurant_id: "R1", veg_type: "veg", jain_friendly: false,
          allergens: [...allergens], name: id, spice_level: 1, rating: 4,
        },
      });
    }
  }, 180_000);

  afterAll(async () => {
    await database?.drop();
  });

  beforeEach(async () => {
    resetRateLimits();
    vi.stubEnv("INTERNAL_SERVICE_KEY", KEY);
    // Some tests change the catalogue.
    await db?.restaurant.update({ where: { id: "R1" }, data: { is_open: true } });
    await db?.dish.update({ where: { id: "PLAIN" }, data: { price: 100, allergens: [] } });
  });

  async function call(handler: Handler, headers: Headers, body: object) {
    const request = new Request("http://localhost/api", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    const response = await handler(request);
    return { status: response.status, body: await response.json() };
  }

  const bearer = (token: string): Headers => ({ authorization: `Bearer ${token}` });

  async function user() {
    resetRateLimits();
    const { body } = await call(evalToken, {}, { diet: "veg", city: "Pune" });
    const row = await db.authToken.findUniqueOrThrow({
      where: { token_hash: hashToken(body.token) },
    });
    return { id: row.user_id, auth: bearer(body.token) };
  }

  /** A Genie token for a new conversation of this user, and the service's headers. */
  async function genie(userId: string) {
    const conversation = await db.conversation.create({ data: { user_id: userId } });
    const { token, row } = newToken("genie", conversation.id);
    await db.authToken.create({ data: { user_id: userId, ...row } });
    const auth = bearer(token);
    return { conversationId: conversation.id, auth, service: { ...auth, "x-service-key": KEY } };
  }

  async function add(auth: Headers, dish_id = "PLAIN", quantity = 1, extra: object = {}) {
    const { status, body } = await call(addItem, auth, { dish_id, quantity, ...extra });
    expect(status, body.message).toBe(200);
    return cartResponse.parse(body);
  }

  async function cartOf(auth: Headers) {
    const response = await getCart(new Request("http://localhost/api", { headers: auth }));
    return cartResponse.parse(await response.json());
  }

  async function ready(auth: Headers, extra: object = {}) {
    const { status, body } = await call(preview, auth, extra);
    expect(status, body.message).toBe(200);
    const parsed = previewResponse.parse(body);
    if (parsed.status !== "ready") throw new Error(`expected ready, got ${parsed.status}`);
    return parsed;
  }

  const placeWith = (auth: Headers, confirmation_id: string) =>
    call(place, auth, { confirmation_id });

  const codeOf = async (result: ReturnType<typeof call>) => (await result).body.code;

  const ordersOf = (userId: string) =>
    db.order.findMany({ where: { user_id: userId }, include: { items: true } });

  async function ask(
    userId: string,
    conversationId: string,
    type: "consent" | "confirmation",
    extra: { confirmation_id?: string; expires_at?: Date } = {},
  ) {
    const cart = await db.cart.findUniqueOrThrow({
      where: { user_id: userId },
      include: { items: { include: { dish: true } } },
    });
    const profile = await db.profile.findUniqueOrThrow({ where: { user_id: userId } });
    return db.approvalQuestion.create({
      data: {
        user_id: userId,
        conversation_id: conversationId,
        type,
        cart_version: cart.version,
        profile_version: profile.version,
        total: cart.items.reduce((sum, item) => sum + item.quantity * item.dish.price, 0),
        expires_at: new Date(Date.now() + 600_000),
        ...extra,
      },
    });
  }

  describe("preview and placement", () => {
    test("closing time stops adding and placing, by a fixed clock", async () => {
    // 22:58 in India, two minutes before this restaurant closes.
    const clock = new Date();
    clock.setUTCHours(17, 28, 0, 0);
    vi.stubEnv("ENFORCE_OPENING_HOURS", "true");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(clock);
    await db.restaurant.update({ where: { id: "R1" }, data: { open_hours: "10:00-23:00" } });
    try {
      const { id, auth } = await user();
      await add(auth);
      const { confirmation_id } = await ready(auth);

      // Three minutes on: closed, while the confirmation is still valid.
      vi.setSystemTime(new Date(clock.getTime() + 3 * 60_000));

      expect(await codeOf(placeWith(auth, confirmation_id))).toBe("restaurant_closed");
      expect(await codeOf(call(addItem, auth, { dish_id: "PLAIN" }))).toBe("restaurant_closed");
      expect(await codeOf(call(preview, auth, {}))).toBe("restaurant_closed");
      expect(await ordersOf(id)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
      vi.stubEnv("ENFORCE_OPENING_HOURS", "false");
      await db.restaurant.update({ where: { id: "R1" }, data: { open_hours: "00:00-23:59" } });
    }
  });

  test("places exactly what was previewed and empties the cart", async () => {
      const { id, auth } = await user();
      await add(auth, "PLAIN", 2, { max_total: 1000, exclude_allergens: ["egg"], diet: "veg" });
      const shown = await ready(auth);
      expect(shown).toMatchObject({ total: 200, cart_version: 1, address: null });
      expect(shown.warnings).toHaveLength(1);
      const minutes = (Date.parse(shown.expires_at) - Date.now()) / 60_000;
      expect(minutes).toBeGreaterThan(4.8);
      expect(minutes).toBeLessThanOrEqual(5);

      const placed = await placeWith(auth, shown.confirmation_id);
      expect(placed.status).toBe(201);
      const order = orderResponse.parse(placed.body);
      expect(order).toMatchObject({ status: "PLACED", total: 200, items: shown.items });

      const [stored] = await ordersOf(id);
      expect(stored).toMatchObject({ total: 200, location_source: "city_centre" });
      expect(stored.items).toMatchObject([{ dish_id: "PLAIN", quantity: 2, unit_price: 100 }]);
      expect(await cartOf(auth)).toMatchObject({
        version: 2, items: [], restaurant: null, max_total: null, diet: null,
        excluded_allergens: [],
      });
    });

    test("an empty cart and a browser cookie are refused", async () => {
      const { id, auth } = await user();
      expect(await codeOf(call(preview, auth, {}))).toBe("cart_empty");
      const { token, row } = newToken("session");
      await db.authToken.create({ data: { user_id: id, ...row } });
      const cookie = { cookie: `session=${token}`, host: "localhost", origin: "http://localhost" };
      for (const handler of [preview, place]) {
        expect((await call(handler, cookie, { confirmation_id: "x" })).status).toBe(401);
      }
    });

    test("restrictions sent to preview are saved, also when it is refused", async () => {
      const { auth } = await user();
      await add(auth, "PANEER");
      expect(await codeOf(call(preview, auth, { exclude_allergens: ["milk"] }))).toBe(
        "allergen_conflict",
      );
      expect(await cartOf(auth)).toMatchObject({ version: 2, excluded_allergens: ["dairy"] });
      expect(await codeOf(call(preview, auth, {}))).toBe("allergen_conflict");
    });

    test("only the latest preview can be placed", async () => {
      const { auth } = await user();
      await add(auth);
      const first = await ready(auth);
      const second = await ready(auth);
      expect(await codeOf(placeWith(auth, first.confirmation_id))).toBe("confirmation_expired");
      expect((await placeWith(auth, second.confirmation_id)).status).toBe(201);
    });

    test("missing, expired and foreign confirmations are refused", async () => {
      const asha = await user();
      const ravi = await user();
      await add(asha.auth);
      await add(ravi.auth);
      const shown = await ready(asha.auth);

      expect(await codeOf(placeWith(asha.auth, "nothing"))).toBe("confirmation_invalid");
      expect(await codeOf(placeWith(ravi.auth, shown.confirmation_id))).toBe("confirmation_invalid");
      const other = await genie(asha.id);
      expect(await codeOf(placeWith(other.auth, shown.confirmation_id))).toBe("confirmation_invalid");

      await db.orderConfirmation.update({
        where: { id: shown.confirmation_id },
        data: { expires_at: new Date() },
      });
      expect(await codeOf(placeWith(asha.auth, shown.confirmation_id))).toBe("confirmation_expired");
      expect(await ordersOf(asha.id)).toEqual([]);
    });

    test("a reused confirmation names the order only to its owner and channel", async () => {
      const asha = await user();
      const ravi = await user();
      await add(asha.auth);
      const shown = await ready(asha.auth);
      const order = (await placeWith(asha.auth, shown.confirmation_id)).body;

      const again = await placeWith(asha.auth, shown.confirmation_id);
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: "confirmation_used", order_id: order.id });
      const conversation = await genie(asha.id);
      for (const auth of [ravi.auth, conversation.auth]) {
        const refused = (await placeWith(auth, shown.confirmation_id)).body;
        expect(refused.code).toBe("confirmation_invalid");
        expect(JSON.stringify(refused)).not.toContain(order.id);
      }
      expect(await ordersOf(asha.id)).toHaveLength(1);
    });

    test("a cart change voids the confirmation", async () => {
      const { auth } = await user();
      await add(auth);
      const shown = await ready(auth);
      await add(auth);
      expect(await codeOf(placeWith(auth, shown.confirmation_id))).toBe("confirmation_expired");
    });

    // Changed behind the approvals' back, so only the check at placement can notice.
    test.each([
      ["a closed restaurant", "restaurant_closed", () =>
        db.restaurant.update({ where: { id: "R1" }, data: { is_open: false } })],
      ["a new price", "cart_changed", () =>
        db.dish.update({ where: { id: "PLAIN" }, data: { price: 120 } })],
      ["a new allergy", "allergen_conflict", async (userId: string) => {
        await db.profile.update({ where: { user_id: userId }, data: { allergens: ["gluten"] } });
        await db.dish.update({ where: { id: "PLAIN" }, data: { allergens: ["gluten"] } });
      }],
      ["a budget", "budget_exceeded", (userId: string) =>
        db.cart.update({ where: { user_id: userId }, data: { max_total: 50 } })],
      ["a delivery limit", "validation_error", (userId: string) =>
        db.cart.update({ where: { user_id: userId }, data: { max_eta_minutes: 1 } })],
      ["a profile version", "cart_changed", (userId: string) =>
        db.profile.update({ where: { user_id: userId }, data: { version: { increment: 1 } } })],
    ])("placement rechecks: %s gives %s", async (_name, code, change) => {
      const { id, auth } = await user();
      await add(auth);
      const shown = await ready(auth);
      await change(id);
      expect(await codeOf(placeWith(auth, shown.confirmation_id))).toBe(code);
      expect(await ordersOf(id)).toEqual([]);
      expect((await cartOf(auth)).items).toHaveLength(1);
    });
  });

  describe("consent above 2,000 rupees", () => {
    async function bigCart() {
      const account = await user();
      const cart = await add(account.auth, "PLAIN", 21);
      return { ...account, ack: { acknowledged_total: cart.total, cart_version: cart.version } };
    }

    test("exactly 2,000 needs none", async () => {
      const { auth } = await user();
      await add(auth, "PLAIN", 20);
      expect((await ready(auth)).total).toBe(2000);
    });

    test("an external client acknowledges the total and version, then places", async () => {
      const { id, auth, ack } = await bigCart();
      expect((await call(preview, auth, {})).body).toEqual({
        status: "consent_required", cart_version: 1, total: 2100, threshold: 2000,
      });
      expect(await codeOf(call(preview, auth, { ...ack, acknowledged_total: 2000 }))).toBe(
        "total_changed",
      );
      expect(await codeOf(call(preview, auth, { ...ack, cart_version: 9 }))).toBe("cart_changed");
      expect(await db.highValueConsent.count({ where: { user_id: id } })).toBe(0);

      const shown = await ready(auth, ack);
      expect((await placeWith(auth, shown.confirmation_id)).status).toBe(201);
      const used = await db.highValueConsent.findMany({ where: { user_id: id } });
      expect(used.every((row) => row.used_at)).toBe(true);
    });

    test("consent holds only for that cart, profile and total", async () => {
      const { id, auth, ack } = await bigCart();
      await ready(auth, ack);
      await db.profile.update({ where: { user_id: id }, data: { version: { increment: 1 } } });
      expect((await call(preview, auth, {})).body.status).toBe("consent_required");

      await ready(auth, ack);
      await add(auth);
      expect((await call(preview, auth, {})).body.status).toBe("consent_required");
    });

    test("a confirmation never outlives its consent", async () => {
      const { id, auth, ack } = await bigCart();
      await ready(auth, ack);
      const soon = new Date(Date.now() + 30_000);
      await db.highValueConsent.updateMany({ where: { user_id: id }, data: { expires_at: soon } });
      expect(Date.parse((await ready(auth)).expires_at)).toBe(soon.getTime());
    });
  });

  describe("Genie", () => {
    async function withCart(quantity = 1) {
      const account = await user();
      await add(account.auth, "PLAIN", quantity);
      return { ...account, ...(await genie(account.id)) };
    }

    test("consent needs the service key and the matching open question", async () => {
      const { id, conversationId, service } = await withCart(21);
      const body = { total: 2100, cart_version: 1 };
      expect((await call(preview, service, {})).body.status).toBe("consent_required");
      expect(await codeOf(call(preview, service, { acknowledged_total: 2100, cart_version: 1 })))
        .toBe("validation_error");
      expect(await codeOf(call(consent, service, body))).toBe("forbidden");

      const question = await ask(id, conversationId, "consent");
      const answer = await call(consent, service, body);
      expect(answer.status).toBe(201);
      consentResponse.parse(answer.body);
      expect(await db.approvalQuestion.findUniqueOrThrow({ where: { id: question.id } }))
        .toMatchObject({ status: "accepted" });
      expect(await codeOf(call(consent, service, body))).toBe("forbidden");
      expect((await ready(service)).total).toBe(2100);
    });

    test("placement needs an approval of the pending confirmation question", async () => {
      const { id, conversationId, auth, service } = await withCart();
      const shown = await ready(service);
      const body = { confirmation_id: shown.confirmation_id };
      expect(await codeOf(placeWith(auth, shown.confirmation_id))).toBe("approval_required");
      expect(await codeOf(call(approve, service, body))).toBe("confirmation_invalid");

      await ask(id, conversationId, "confirmation", { confirmation_id: shown.confirmation_id });
      const answer = await call(approve, service, body);
      expect(answer.status).toBe(201);
      approveResponse.parse(answer.body);
      expect(await codeOf(call(approve, service, body))).toBe("confirmation_invalid");

      expect((await placeWith(auth, shown.confirmation_id)).status).toBe(201);
      expect(await codeOf(call(approve, service, body))).toBe("confirmation_used");
    });

    test("an expired question or another conversation cannot approve", async () => {
      const { id, conversationId, service } = await withCart();
      const shown = await ready(service);
      const body = { confirmation_id: shown.confirmation_id };
      await ask(id, conversationId, "confirmation", {
        confirmation_id: shown.confirmation_id,
        expires_at: new Date(),
      });
      expect(await codeOf(call(approve, service, body))).toBe("confirmation_invalid");

      const elsewhere = await genie(id);
      expect(await codeOf(call(approve, elsewhere.service, body))).toBe("confirmation_invalid");
      expect(await codeOf(placeWith(elsewhere.auth, shown.confirmation_id))).toBe(
        "confirmation_invalid",
      );
    });

    test("two clicks approve once", async () => {
      const { id, conversationId, service } = await withCart();
      const shown = await ready(service);
      await ask(id, conversationId, "confirmation", { confirmation_id: shown.confirmation_id });
      const body = { confirmation_id: shown.confirmation_id };
      const answers = await Promise.all([call(approve, service, body), call(approve, service, body)]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
    });

    test("only the Genie service may record what a person agreed to", async () => {
      const { auth: external } = await user();
      const { auth, service } = await withCart();
      const callers = [
        auth,
        { ...auth, "x-service-key": "wrong" },
        { ...external, "x-service-key": KEY },
      ];
      for (const handler of [consent, approve]) {
        for (const headers of callers) {
          const answer = await call(handler, headers, {});
          expect(answer.body.code).toBe("forbidden");
          expect(JSON.stringify(answer.body)).not.toContain(KEY);
        }
        expect((await call(handler, { "x-service-key": KEY }, {})).status).toBe(401);
      }
      vi.stubEnv("INTERNAL_SERVICE_KEY", "");
      expect(await codeOf(call(approve, service, {}))).toBe("forbidden");
    });
  });

  describe("at the same moment", () => {
    test("five placements make one order", async () => {
      const { id, auth } = await user();
      await add(auth);
      const shown = await ready(auth);
      const answers = await Promise.all(
        Array.from({ length: 5 }, () => placeWith(auth, shown.confirmation_id)),
      );
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409, 409, 409, 409]);
      expect(await ordersOf(id)).toHaveLength(1);
    });

    test("an edit during placement never changes what is ordered", async () => {
      for (let round = 0; round < 8; round++) {
        const { id, auth } = await user();
        await add(auth);
        const shown = await ready(auth);
        const [placed] = await Promise.all([
          placeWith(auth, shown.confirmation_id),
          add(auth, "PANEER"),
        ]);
        const orders = await ordersOf(id);
        expect(orders).toHaveLength(placed.status === 201 ? 1 : 0);
        for (const order of orders) {
          expect(order.items.map((item) => item.dish_id)).toEqual(["PLAIN"]);
          expect(order.total).toBe(100);
        }
      }
    });
  });
});
