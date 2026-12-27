import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { POST as signup } from "@/app/api/auth/signup/route";
import { POST as addItem } from "@/app/api/cart/items/route";
import { GET as getCart } from "@/app/api/cart/route";
import { POST as evalToken } from "@/app/api/eval/token/route";
import { PATCH as patchProfile } from "@/app/api/profile/route";
import type { PrismaClient } from "@/generated/prisma/client";
import { hashToken, newToken } from "@/lib/auth/tokens";
import { cartResponse } from "@/lib/contracts/orders";
import { resetRateLimits } from "@/lib/rate-limit";
import { createTestDatabase, testServerUrl } from "@/lib/test-database";

const ORIGIN = "http://localhost:3000";

describe.skipIf(!testServerUrl)("cart", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: PrismaClient;

  beforeAll(async () => {
    // .env may name a real database. The routes must only ever see the test one.
    vi.stubEnv("DATABASE_URL", "");
    database = await createTestDatabase();
    db = database.db;
    vi.stubEnv("DATABASE_URL", database.url);

    const restaurant = (id: string, city: string, is_open = true) =>
      db.restaurant.create({
        data: {
          id, city, is_open, name: `Kitchen ${id}`, cuisine: "x", description: "SECRET TEXT",
          lat: 18.5, lng: 73.8, rating: 4, open_hours: "00:00-23:59", price_band: 1,
        },
      });
    await restaurant("R1", "Pune");
    await restaurant("R2", "Pune");
    await restaurant("R3", "Pune", false);
    await restaurant("R4", "Mumbai");

    for (const [id, restaurant_id, price, veg_type, allergens, jain_friendly, prep_minutes] of [
      ["PLAIN", "R1", 100, "veg", [], false, 10],
      ["PANEER", "R1", 200, "veg", ["dairy"], false, 30],
      ["JAIN", "R1", 50, "veg", [], true, 5],
      ["EGG", "R1", 120, "egg", ["egg"], false, 10],
      ["CHICKEN", "R1", 300, "nonveg", [], false, 20],
      ["OTHER", "R2", 100, "veg", [], false, 10],
      ["CLOSED", "R3", 100, "veg", [], false, 10],
      ["FAR", "R4", 100, "veg", [], false, 10],
    ] as const) {
      await db.dish.create({
        data: {
          id, restaurant_id, price, veg_type, jain_friendly, prep_minutes,
          allergens: [...allergens], name: id, spice_level: 1, rating: 4,
        },
      });
    }
  }, 180_000);

  afterAll(async () => {
    await database?.drop();
  });

  beforeEach(() => resetRateLimits());

  type Headers = Record<string, string>;

  async function user(profile: object = {}) {
    resetRateLimits();
    const body = JSON.stringify({ diet: "nonveg", city: "Pune", ...profile });
    const response = await evalToken(new Request(`${ORIGIN}/api`, { method: "POST", body }));
    const { token } = await response.json();
    const row = await db.authToken.findUniqueOrThrow({ where: { token_hash: hashToken(token) } });
    return { id: row.user_id, auth: { authorization: `Bearer ${token}` } as Headers };
  }

  const post = (auth: Headers, body: object) =>
    addItem(new Request(`${ORIGIN}/api/cart/items`, { method: "POST", headers: auth, body: JSON.stringify(body) }));

  async function add(auth: Headers, dish_id: string, extra: object = {}) {
    const response = await post(auth, { dish_id, ...extra });
    const json = await response.json();
    expect(json.code, json.message).toBeUndefined();
    return cartResponse.parse(json);
  }

  async function refused(auth: Headers, dish_id: string, extra: object = {}) {
    const response = await post(auth, { dish_id, ...extra });
    return (await response.json()) as { code: string; message: string };
  }

  async function view(auth: Headers) {
    const response = await getCart(new Request(`${ORIGIN}/api/cart`, { headers: auth }));
    return cartResponse.parse(await response.json());
  }

  const lines = (cart: Awaited<ReturnType<typeof view>>) =>
    cart.items.map((item) => `${item.dish_id}x${item.quantity}`);

  describe("items and totals", () => {
    test("an empty cart, then adding, setting and removing", async () => {
      const { auth } = await user();
      expect(await view(auth)).toEqual({
        version: 0, restaurant: null, items: [], total: 0, eta_minutes: null,
        max_total: null, max_eta_minutes: null, diet: null, excluded_allergens: [],
      });

      await add(auth, "PLAIN");
      await add(auth, "PANEER", { quantity: 2 });
      const cart = await add(auth, "PLAIN", { quantity: 2 });
      expect(lines(cart)).toEqual(["PANEERx2", "PLAINx3"]);
      expect(cart).toMatchObject({ version: 3, total: 700, restaurant: { id: "R1", name: "Kitchen R1" } });
      // The slowest dish counts, and quantity adds nothing.
      expect(cart.eta_minutes).toBeGreaterThanOrEqual(30);
      expect(JSON.stringify(cart)).not.toContain("SECRET");

      expect(lines(await add(auth, "PLAIN", { mode: "set", quantity: 1 }))).toEqual(["PANEERx2", "PLAINx1"]);
      expect(lines(await add(auth, "PANEER", { mode: "set", quantity: 0 }))).toEqual(["PLAINx1"]);
    });

    test("a request that changes nothing does not raise the version", async () => {
      const { auth } = await user();
      await add(auth, "PLAIN");
      await add(auth, "PANEER", { mode: "set", quantity: 0 });
      expect((await add(auth, "PLAIN", { mode: "set", quantity: 1 })).version).toBe(1);
    });

    test("the quantity limit applies to the resulting quantity", async () => {
      const { auth } = await user();
      await add(auth, "PLAIN", { quantity: 100 });
      expect((await refused(auth, "PLAIN")).code).toBe("validation_error");
      expect((await view(auth)).total).toBe(10_000);
    });
  });

  describe("guardrails", () => {
    test.each([
      [{ allergens: ["dairy"] }, "PANEER", "allergen_conflict"],
      [{ diet: "veg" }, "CHICKEN", "diet_conflict"],
      [{ diet: "veg" }, "EGG", "diet_conflict"],
      [{ diet: "jain" }, "PLAIN", "diet_conflict"],
      [{}, "CLOSED", "restaurant_closed"],
      [{}, "FAR", "different_city"],
      [{}, "MISSING", "not_found"],
    ])("profile %o refuses %s", async (profile, dish, code) => {
      const { auth } = await user(profile);
      expect((await refused(auth, dish)).code).toBe(code);
      expect(await view(auth)).toMatchObject({ version: 0, items: [], restaurant: null });
    });

    test("a second restaurant is refused until the cart is emptied", async () => {
      const { auth } = await user();
      await add(auth, "PLAIN");
      expect((await refused(auth, "OTHER")).code).toBe("different_restaurant");
      expect(lines(await view(auth))).toEqual(["PLAINx1"]);
      await add(auth, "PLAIN", { mode: "set", quantity: 0 });
      expect((await add(auth, "OTHER")).restaurant).toMatchObject({ id: "R2" });
    });
  });

  describe("restrictions stated for the order", () => {
    test("exclusions add up, the strictest diet stays, and both survive an emptied cart", async () => {
      const { auth } = await user();
      await add(auth, "JAIN", { diet: "veg", exclude_allergens: ["milk"] });
      await add(auth, "JAIN", { diet: "Jain", exclude_allergens: ["eggs"] });
      await add(auth, "JAIN", { diet: "nonveg" });
      const emptied = await add(auth, "JAIN", { mode: "set", quantity: 0 });
      expect(emptied).toMatchObject({ diet: "jain", excluded_allergens: ["dairy", "egg"] });
      expect((await refused(auth, "PLAIN")).code).toBe("diet_conflict");
    });

    test("a new exclusion that the cart breaks is kept, and blocks additions", async () => {
      const { auth } = await user();
      await add(auth, "PANEER");
      const answer = await refused(auth, "PLAIN", { exclude_allergens: ["dairy"] });
      expect(answer).toMatchObject({ code: "allergen_conflict" });
      expect(answer.message).toContain("Remove PANEER first");
      expect(answer.message).toContain("saved");
      expect(await view(auth)).toMatchObject({ version: 2, excluded_allergens: ["dairy"] });

      // Still blocked without repeating the exclusion; removing is allowed.
      expect((await refused(auth, "PLAIN")).code).toBe("allergen_conflict");
      await add(auth, "PANEER", { mode: "set", quantity: 0 });
      expect(lines(await add(auth, "PLAIN"))).toEqual(["PLAINx1"]);
    });

    test("the restriction is kept when the new dish is the one that breaks it", async () => {
      const { auth } = await user();
      expect((await refused(auth, "PANEER", { exclude_allergens: ["dairy"] })).code).toBe("allergen_conflict");
      expect((await refused(auth, "PANEER")).code).toBe("allergen_conflict");
    });

    test("unknown words save nothing", async () => {
      const { auth } = await user();
      for (const extra of [{ exclude_allergens: ["dairy", "sesame"] }, { diet: "keto" }]) {
        expect((await refused(auth, "PLAIN", extra)).code).toBe("validation_error");
      }
      expect(await view(auth)).toMatchObject({ version: 0, excluded_allergens: [], diet: null });
    });

    test("the order budget holds until a new one is stated; the profile budget does not block", async () => {
      const { auth } = await user({ budget: 50 });
      await add(auth, "PLAIN", { max_total: 250 });
      await add(auth, "PLAIN");
      expect((await refused(auth, "PLAIN")).code).toBe("budget_exceeded");
      expect(await view(auth)).toMatchObject({ total: 200, max_total: 250 });
      expect(await add(auth, "PLAIN", { max_total: 300 })).toMatchObject({ total: 300, max_total: 300 });
    });

    test("a lower budget that the cart already breaks is kept", async () => {
      const { auth } = await user();
      await add(auth, "PLAIN", { quantity: 3 });
      expect((await refused(auth, "PLAIN", { max_total: 150 })).code).toBe("budget_exceeded");
      expect(await view(auth)).toMatchObject({ total: 300, max_total: 150 });
      // Reducing is still allowed.
      expect((await add(auth, "PLAIN", { mode: "set", quantity: 1 })).total).toBe(100);
    });
  });

  // Every restaurant of these tests is at one spot, so delivery is the longest
  // preparation: JAIN 5, PLAIN and CHICKEN 10 and 20, PANEER 30 minutes.
  describe("delivery time limit", () => {
    test("is kept on the cart and checked on additions", async () => {
      const { auth } = await user();
      expect((await add(auth, "PLAIN", { max_eta_minutes: 20 })).max_eta_minutes).toBe(20);
      const answer = await refused(auth, "PANEER");
      expect(answer).toMatchObject({ code: "validation_error" });
      expect(answer.message).toContain("30 minutes");
      expect(lines(await view(auth))).toEqual(["PLAINx1"]);
      await add(auth, "CHICKEN");
    });

    test("survives removals and swaps, and changes only when stated", async () => {
      const { auth } = await user();
      await add(auth, "PLAIN", { max_eta_minutes: 20 });
      await add(auth, "PLAIN", { mode: "set", quantity: 0 });
      expect((await view(auth)).max_eta_minutes).toBe(20);
      expect((await refused(auth, "PANEER")).code).toBe("validation_error");
      expect((await add(auth, "PANEER", { max_eta_minutes: 45 })).max_eta_minutes).toBe(45);
    });

    test("a tighter limit that the cart breaks is kept and blocks additions", async () => {
      const { auth } = await user();
      await add(auth, "PANEER");
      const answer = await refused(auth, "PLAIN", { max_eta_minutes: 15 });
      expect(answer.message).toContain("saved");
      expect(await view(auth)).toMatchObject({ version: 2, max_eta_minutes: 15 });
      expect((await refused(auth, "PANEER")).code).toBe("validation_error");
      // Reducing and removing are still allowed.
      await add(auth, "PANEER", { mode: "set", quantity: 0 });
      await add(auth, "PLAIN");
    });

    test("is checked against the saved address", async () => {
      const { id, auth } = await user();
      await add(auth, "PLAIN", { max_eta_minutes: 20 });
      await db.profile.update({ where: { user_id: id }, data: { lat: 18.8, lng: 73.8 } });
      expect((await refused(auth, "PLAIN")).code).toBe("validation_error");
      await add(auth, "PLAIN", { mode: "set", quantity: 0 });
    });
  });

  describe("reset for a new order", () => {
    async function restricted() {
      const account = await user({ diet: "veg", allergens: ["egg"] });
      await add(account.auth, "JAIN", {
        diet: "jain", exclude_allergens: ["dairy"], max_total: 500, max_eta_minutes: 60,
      });
      return account;
    }

    test("clears the cart and its restrictions, then adds the dish", async () => {
      const { auth } = await restricted();
      const cart = await add(auth, "PANEER", { reset: true });
      expect(cart).toMatchObject({
        version: 2, total: 200, diet: null, excluded_allergens: [], max_total: null,
        max_eta_minutes: null,
      });
      expect(lines(cart)).toEqual(["PANEERx1"]);
    });

    test("can move to another restaurant and state new restrictions", async () => {
      const { auth } = await restricted();
      const cart = await add(auth, "OTHER", { reset: true, max_total: 150, quantity: 1 });
      expect(cart).toMatchObject({ restaurant: { id: "R2" }, max_total: 150, diet: null });
    });

    test.each([
      ["EGG", {}, "diet_conflict"],
      ["CLOSED", {}, "restaurant_closed"],
      ["MISSING", {}, "not_found"],
      ["PLAIN", { max_total: 50 }, "budget_exceeded"],
      ["PANEER", { max_eta_minutes: 10 }, "validation_error"],
    ])("a refused reset with %s %o changes nothing", async (dish, extra, code) => {
      const { auth } = await restricted();
      const before = await view(auth);
      const answer = await refused(auth, dish, { ...extra, reset: true });
      expect(answer.code).toBe(code);
      expect(answer.message).toContain("The cart was not changed");
      expect(await view(auth)).toEqual(before);
    });

    test("a refused reset still saves a new allergy, and only that", async () => {
      const { id, auth } = await restricted();
      const before = await view(auth);
      const conversation = await db.conversation.create({ data: { user_id: id } });
      const consent = await db.highValueConsent.create({
        data: {
          user_id: id, channel: "genie", conversation_id: conversation.id, cart_version: 1,
          profile_version: 1, total: 50, expires_at: new Date(Date.now() + 600_000),
        },
      });

      const answer = await refused(auth, "PANEER", {
        reset: true, exclude_allergens: ["peanuts"], diet: "nonveg", max_total: 9000,
        max_eta_minutes: 10,
      });
      expect(answer.message).toContain("allergen exclusions are saved");
      expect(await view(auth)).toEqual({
        ...before,
        version: before.version + 1,
        excluded_allergens: ["dairy", "peanut"],
      });
      const voided = await db.highValueConsent.findUniqueOrThrow({ where: { id: consent.id } });
      expect(voided.expires_at <= new Date()).toBe(true);

      // An exclusion the cart already has changes nothing.
      await refused(auth, "PANEER", { reset: true, exclude_allergens: ["milk"] });
      expect((await view(auth)).version).toBe(before.version + 1);
    });

    test("an allergy kept from a refused reset blocks a cart that breaks it", async () => {
      const { auth } = await user();
      await add(auth, "PANEER");
      const answer = await refused(auth, "CLOSED", { reset: true, exclude_allergens: ["dairy"] });
      expect(answer.code).toBe("restaurant_closed");
      expect(await view(auth)).toMatchObject({ total: 200, excluded_allergens: ["dairy"] });
      expect((await refused(auth, "PLAIN")).message).toContain("Remove PANEER first");
    });

    test("never clears the profile's allergies or diet", async () => {
      const { auth } = await user({ diet: "veg", allergens: ["dairy"] });
      expect((await refused(auth, "PANEER", { reset: true })).code).toBe("allergen_conflict");
      expect((await refused(auth, "CHICKEN", { reset: true })).code).toBe("diet_conflict");
    });

    test("only happens when asked", async () => {
      const { auth } = await restricted();
      await add(auth, "JAIN", { mode: "set", quantity: 0 });
      await add(auth, "JAIN", { reset: false });
      expect(await view(auth)).toMatchObject({ diet: "jain", max_total: 500, max_eta_minutes: 60 });
    });
  });

  describe("profile changes", () => {
    test("a new allergy keeps the item visible, blocks additions and cannot be overridden", async () => {
      const { id, auth } = await user();
      await add(auth, "PANEER");
      await db.profile.update({ where: { user_id: id }, data: { allergens: ["dairy"] } });
      expect(lines(await view(auth))).toEqual(["PANEERx1"]);
      expect((await refused(auth, "PLAIN")).code).toBe("allergen_conflict");
      expect((await refused(auth, "PANEER")).code).toBe("allergen_conflict");
      await add(auth, "PANEER", { mode: "set", quantity: 0 });
      await add(auth, "PLAIN");
    });

    test("an allergy saved while a dish is being added never lets it in unnoticed", async () => {
      for (let round = 0; round < 5; round++) {
        const email = `race${round}@example.com`;
        const account = { email, password: "a-long-password", name: "A", city: "Pune", diet: "nonveg" };
        const headers = { host: "localhost:3000", origin: ORIGIN };
        const created = await signup(
          new Request(`${ORIGIN}/api`, { method: "POST", headers, body: JSON.stringify(account) }),
        );
        const browser = { ...headers, cookie: created.headers.get("set-cookie")!.split(";")[0] };

        await Promise.all([
          post(browser, { dish_id: "PANEER" }),
          patchProfile(new Request(`${ORIGIN}/api`, { method: "PATCH", headers: browser, body: '{"allergens":["dairy"]}' })),
        ]);
        // Whichever ran first, nothing further can be added beside an unsafe dish.
        const cart = await view(browser);
        const next = await (await post(browser, { dish_id: "PLAIN" })).json();
        expect(next.code).toBe(cart.items.length ? "allergen_conflict" : undefined);
      }
    });
  });

  describe("changing city", () => {
    async function session() {
      resetRateLimits();
      const account = {
        email: `city-${crypto.randomUUID()}@example.com`, password: "a-long-password", name: "A",
        city: "Pune", diet: "nonveg",
      };
      const headers = { host: "localhost:3000", origin: ORIGIN };
      const response = await signup(
        new Request(`${ORIGIN}/api`, { method: "POST", headers, body: JSON.stringify(account) }),
      );
      return { ...headers, cookie: response.headers.get("set-cookie")!.split(";")[0] };
    }

    const patch = (headers: Headers, body: object) =>
      patchProfile(new Request(`${ORIGIN}/api`, { method: "PATCH", headers, body: JSON.stringify(body) }));

    test("empties the cart and keeps what the order excludes", async () => {
      const auth = await session();
      const before = await add(auth, "PLAIN", { exclude_allergens: ["egg"] });
      expect((await patch(auth, { city: "Mumbai" })).status).toBe(200);
      expect(await view(auth)).toMatchObject({
        version: before.version + 1, restaurant: null, items: [], total: 0,
        excluded_allergens: ["egg"],
      });
      expect(lines(await add(auth, "FAR"))).toEqual(["FARx1"]);
    });

    test("saving the same city or another setting keeps the cart", async () => {
      const auth = await session();
      await add(auth, "PLAIN");
      await patch(auth, { city: "Pune", budget: 900 });
      expect(lines(await view(auth))).toEqual(["PLAINx1"]);
    });
  });

  describe("approvals", () => {
    test("every change voids this user's pending approvals", async () => {
      const { id, auth } = await user();
      await add(auth, "PANEER");
      const conversation = await db.conversation.create({ data: { user_id: id } });
      const pending = () =>
        db.highValueConsent.create({
          data: {
            user_id: id, channel: "genie", conversation_id: conversation.id, cart_version: 1,
            profile_version: 1, total: 200, expires_at: new Date(Date.now() + 600_000),
          },
        });
      const expired = async (consentId: string) =>
        (await db.highValueConsent.findUniqueOrThrow({ where: { id: consentId } })).expires_at <= new Date();

      for (const change of [
        () => add(auth, "PLAIN"),
        () => add(auth, "PLAIN", { mode: "set", quantity: 0 }),
        () => refused(auth, "PLAIN", { exclude_allergens: ["dairy"] }),
      ]) {
        const consent = await pending();
        await change();
        expect(await expired(consent.id)).toBe(true);
      }
      const untouched = await pending();
      await refused(auth, "MISSING");
      expect(await expired(untouched.id)).toBe(false);
    });
  });

  describe("concurrent changes", () => {
    test("ten additions at once are all counted", async () => {
      const { auth } = await user();
      await Promise.all(Array.from({ length: 10 }, () => add(auth, "PLAIN")));
      expect(await view(auth)).toMatchObject({ version: 10, total: 1000 });
    });

    test("together they cannot pass the budget", async () => {
      const { auth } = await user();
      await add(auth, "PLAIN", { max_total: 300 });
      const answers = await Promise.all(Array.from({ length: 8 }, () => post(auth, { dish_id: "PLAIN" })));
      expect(answers.filter((answer) => answer.status === 200)).toHaveLength(2);
      expect((await view(auth)).total).toBe(300);
    });

    test("two restaurants at once end up as one", async () => {
      for (let round = 0; round < 5; round++) {
        const { auth } = await user();
        const answers = await Promise.all([post(auth, { dish_id: "PLAIN" }), post(auth, { dish_id: "OTHER" })]);
        expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
        expect((await view(auth)).items).toHaveLength(1);
      }
    });
  });

  describe("who may call", () => {
    test("each user has their own cart", async () => {
      const asha = await user();
      const ravi = await user();
      await add(asha.auth, "PLAIN");
      expect((await view(ravi.auth)).items).toEqual([]);
      await add(ravi.auth, "OTHER");
      expect(lines(await view(asha.auth))).toEqual(["PLAINx1"]);
    });

    test("a browser must send its own origin; a bearer token need not", async () => {
      const { id, auth } = await user();
      const { token, row } = newToken("session");
      await db.authToken.create({ data: { user_id: id, ...row } });
      const cookie = { host: "localhost:3000", cookie: `session=${token}` };

      for (const origin of [{}, { origin: "http://evil.example" }] as Headers[]) {
        expect((await refused({ ...cookie, ...origin }, "PLAIN")).code).toBe("forbidden");
        await add({ ...auth, ...origin }, "PLAIN");
      }
      await add({ ...cookie, origin: ORIGIN }, "PLAIN");
      expect((await view(cookie)).total).toBe(300);
      expect((await refused({ authorization: "Bearer tw_unknown" }, "PLAIN")).code).toBe("unauthorized");
    });
  });
});
