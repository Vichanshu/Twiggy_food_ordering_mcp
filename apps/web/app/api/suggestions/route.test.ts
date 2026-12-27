import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { GET } from "@/app/api/suggestions/route";
import type { Allergen, Diet, PrismaClient } from "@/generated/prisma/client";
import { newToken } from "@/lib/auth/tokens";
import { suggestionsResponse } from "@/lib/contracts/suggestions";
import { resetRateLimits } from "@/lib/rate-limit";
import { createTestDatabase, testServerUrl } from "@/lib/test-database";
import { clearWeatherCache } from "@/lib/weather";

// 13:00, 17:00 and 08:00 in India.
const LUNCH = new Date("2026-12-27T07:30:00Z");
const EVENING = new Date("2026-12-27T11:30:00Z");
const BREAKFAST = new Date("2026-12-27T02:30:00Z");

const forecast = (weather_code: number, temperature_2m: number) =>
  vi.fn(async () => Response.json({ current: { weather_code, temperature_2m } }));

describe.skipIf(!testServerUrl)("suggestions", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: PrismaClient;
  let count = 0;

  beforeAll(async () => {
    // .env may name a real database. The routes must only ever see the test one.
    vi.stubEnv("DATABASE_URL", "");
    database = await createTestDatabase();
    db = database.db;
    vi.stubEnv("DATABASE_URL", database.url);

    for (const [id, city, is_open] of [
      ["R1", "Pune", true],
      ["SHUT", "Pune", false],
      ["R2", "Delhi", true],
    ] as const) {
      await db.restaurant.create({
        data: {
          id,
          city,
          is_open,
          name: `Kitchen ${id}`,
          cuisine: "x",
          description: "x",
          lat: 18.5204,
          lng: 73.8567,
          rating: 4,
          open_hours: "00:00-23:59",
          price_band: 1,
        },
      });
    }
    for (const [id, restaurant_id, name, price, veg_type, allergens] of [
      ["THALI", "R1", "Veg Thali", 200, "veg", ["dairy"]],
      ["RICE", "R1", "Jeera Rice", 150, "veg", []],
      ["BIRYANI", "R1", "Egg Biryani", 250, "egg", ["egg"]],
      ["VADA", "R1", "Medu Vada", 80, "veg", []],
      ["DEAR", "R1", "Lemon Rice", 900, "veg", []],
      ["IDLI", "R1", "Idli Sambar", 90, "veg", []],
      ["CUSTARD", "R1", "Fruit Custard", 100, "veg", ["dairy"]],
      ["SHUT_DAL", "SHUT", "Dal Makhani", 100, "veg", []],
      ["DELHI_DAL", "R2", "Dal Makhani", 100, "veg", []],
    ] as const) {
      await db.dish.create({
        data: {
          id,
          restaurant_id,
          name,
          price,
          veg_type,
          allergens: [...allergens],
          jain_friendly: false,
          prep_minutes: 10,
          spice_level: 1,
          rating: 4,
        },
      });
    }
  }, 180_000);

  afterAll(async () => {
    await database?.drop();
  });

  beforeEach(() => {
    resetRateLimits();
    clearWeatherCache();
    // Only the clock is faked, so the database still runs.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(LUNCH);
    vi.stubGlobal("fetch", forecast(0, 25));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function person(diet: Diet = "nonveg", allergens: Allergen[] = [], budget = 500) {
    count += 1;
    const { token, row } = newToken("session");
    const user = await db.user.create({
      data: {
        email: `s${count}@example.com`,
        password_hash: "x",
        name: "S",
        // A saved location, which must never reach the weather service.
        profile: { create: { city: "Pune", diet, allergens, budget, lat: 18.61234, lng: 73.91234 } },
        auth_tokens: { create: row },
      },
    });
    return { id: user.id, cookie: `session=${token}` };
  }

  async function suggest(who: { cookie: string }) {
    const response = await GET(
      new Request("http://localhost/api/suggestions", { headers: { cookie: who.cookie } }),
    );
    expect(response.status).toBe(200);
    return suggestionsResponse.parse(await response.json());
  }

  const ids = (answer: { dishes: { dish_id: string }[] }) => answer.dishes.map((d) => d.dish_id);

  test("real dishes for the meal, with their price and delivery time", async () => {
    const answer = await suggest(await person());
    expect(answer).toMatchObject({ city: "Pune", meal: "lunch", weather: "mild" });
    // Lemon Rice is over budget, Dal Makhani is only at a closed or far restaurant.
    expect(ids(answer)).toEqual(["THALI", "BIRYANI", "RICE"]);
    expect(answer.dishes[0]).toMatchObject({ price: 200, restaurant_name: "Kitchen R1" });
    expect(answer.dishes[0].eta_minutes).toBeGreaterThan(10);
  });

  test("the time of day changes what is offered", async () => {
    const who = await person();
    vi.setSystemTime(BREAKFAST);
    expect(ids(await suggest(who))).toEqual(["IDLI", "VADA"]);
    vi.setSystemTime(EVENING);
    expect(ids(await suggest(who))).toEqual([]);
  });

  test("rain and heat put their dishes first", async () => {
    const who = await person();
    vi.stubGlobal("fetch", forecast(61, 24));
    expect(await suggest(who)).toMatchObject({ weather: "rainy", dishes: [{ dish_id: "VADA" }, {}, {}, {}] });
    clearWeatherCache();
    vi.stubGlobal("fetch", forecast(0, 38));
    expect(ids(await suggest(who))[0]).toBe("CUSTARD");
  });

  test("diet, allergies, budget and the cart's restrictions always apply", async () => {
    vi.stubGlobal("fetch", forecast(0, 38));
    expect(ids(await suggest(await person("veg")))).not.toContain("BIRYANI");
    expect(ids(await suggest(await person("nonveg", ["dairy"])))).toEqual(["BIRYANI", "RICE"]);
    expect(ids(await suggest(await person("nonveg", [], 120)))).toEqual(["CUSTARD"]);

    const who = await person();
    await db.cart.create({ data: { user_id: who.id, diet: "veg", excluded_allergens: ["dairy"] } });
    expect(ids(await suggest(who))).toEqual(["RICE"]);
  });

  test.each([
    ["the request fails", () => Promise.reject(new Error("offline"))],
    ["the request times out", () => Promise.reject(new DOMException("slow", "TimeoutError"))],
    ["the service errors", async () => new Response("no", { status: 500 })],
    ["the reply is not JSON", async () => new Response("<html>")],
    ["the reply has no weather", async () => Response.json({ error: true })],
  ])("suggestions still work when %s", async (_, reply) => {
    vi.stubGlobal("fetch", vi.fn(reply));
    const answer = await suggest(await person());
    expect(answer.weather).toBeNull();
    expect(ids(answer)).toEqual(["THALI", "BIRYANI", "RICE"]);
  });

  test("the weather is asked once per city and refreshed later, and sends only the city", async () => {
    const asked = forecast(61, 24);
    vi.stubGlobal("fetch", asked);
    const [first, second] = [await person("veg"), await person("nonveg", ["dairy"])];
    // Each person still gets their own list.
    expect(ids(await suggest(first))).not.toEqual(ids(await suggest(second)));
    expect(asked).toHaveBeenCalledTimes(1);

    const url = new URL(String((asked.mock.calls[0] as unknown[])[0]));
    expect(url.host).toBe("api.open-meteo.com");
    expect([...url.searchParams.keys()]).toEqual(["latitude", "longitude", "current"]);
    // The middle of the city's restaurants, not the saved location.
    expect(url.searchParams.get("latitude")).toBe("18.52");

    vi.setSystemTime(new Date(LUNCH.getTime() + 31 * 60_000));
    await suggest(first);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  test("only a signed-in browser may ask", async () => {
    const { token, row } = newToken("mcp");
    await db.user.create({ data: { profile: { create: { city: "Pune", diet: "veg" } }, auth_tokens: { create: row } } });
    for (const headers of [{}, { authorization: `Bearer ${token}` }] as Record<string, string>[]) {
      const response = await GET(new Request("http://localhost/api/suggestions", { headers }));
      expect(response.status).toBe(401);
    }
  });
});
