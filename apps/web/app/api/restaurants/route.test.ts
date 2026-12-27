import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { GET as getDish } from "@/app/api/dishes/[id]/route";
import { POST as evalToken } from "@/app/api/eval/token/route";
import { GET as getMenu } from "@/app/api/restaurants/[id]/menu/route";
import { GET as search } from "@/app/api/restaurants/route";
import { hashToken } from "@/lib/auth/tokens";
import { dishResponse, menuResponse, searchResponse } from "@/lib/contracts/catalog";
import { ALLERGENS, DIETS } from "@/lib/contracts/common";
import { resetRateLimits } from "@/lib/rate-limit";
import { dietAllows } from "@/lib/rules/dish-rules";
import { CITIES } from "@/lib/rules/normalise";
import { createTestDatabase, testServerUrl } from "@/lib/test-database";
import { seed } from "@/prisma/seed-data";

// The supplied data, to work out the right answers independently.
const read = (file: string) =>
  JSON.parse(readFileSync(new URL(`../../../../../data/twiggy_genie_v1/${file}`, import.meta.url), "utf8"));
type Source = {
  id: string;
  restaurant_id: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: (typeof ALLERGENS)[number][];
  price: number;
  spice_level: number;
  name: string;
};
const restaurants: { id: string; city: string; is_open: boolean; cuisine: string; rating: number; name: string; description: string }[] =
  read("restaurants.json");
const dishes: Source[] = read("dishes.json");
const restaurantOf = new Map(restaurants.map((restaurant) => [restaurant.id, restaurant]));
const sourceOf = new Map(dishes.map((dish) => [dish.id, dish]));

describe.skipIf(!testServerUrl)("search, menu and dish", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;

  beforeAll(async () => {
    // .env may name a real database. The routes must only ever see the test one.
    vi.stubEnv("DATABASE_URL", "");
    database = await createTestDatabase();
    await seed(database.db);
    vi.stubEnv("DATABASE_URL", database.url);
  }, 180_000);

  afterAll(async () => {
    await database?.drop();
  });

  beforeEach(() => resetRateLimits());

  async function userToken(profile: object = {}): Promise<string> {
    resetRateLimits();
    const body = JSON.stringify({ diet: "nonveg", city: "Bengaluru", ...profile });
    const response = await evalToken(new Request("http://localhost/api/eval/token", { method: "POST", body }));
    return (await response.json()).token;
  }

  const request = (path: string, token: string) =>
    new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } });
  const withId = (id: string) => ({ params: Promise.resolve({ id }) });

  async function find(token: string, query = "") {
    const response = await search(request(`/api/restaurants?${query}`, token));
    expect(response.status).toBe(200);
    return searchResponse.parse(await response.json());
  }

  async function menu(token: string, id: string, query = "") {
    const response = await getMenu(request(`/api/restaurants/${id}/menu?${query}`, token), withId(id));
    expect(response.status).toBe(200);
    return menuResponse.parse(await response.json());
  }

  const inCity = (city: string) => restaurants.filter((restaurant) => restaurant.city === city);
  const dishesOf = (id: string) => dishes.filter((dish) => dish.restaurant_id === id);
  const closed = restaurants.find((restaurant) => !restaurant.is_open)!;

  test("a search finds the words of a dish name in any order", async () => {
    const token = await userToken();
    const names = async (query: string) =>
      (await find(token, `query=${encodeURIComponent(query)}&limit=50`)).restaurants.flatMap((r) =>
        r.dishes.map((dish) => dish.id),
      );

    const inOrder = await names("paneer butter");
    expect(inOrder.length).toBeGreaterThan(0);
    expect(await names("Butter  paneer")).toEqual(inOrder);
    // Every word has to be there.
    expect(await names("butter paneer biryani")).toEqual([]);
    // Spaces alone are not a search for everything.
    expect(await names("  ")).toEqual([]);
  });

  describe("safety", () => {
    test("no diet, city or allergy ever shows an unsafe dish", async () => {
      const allergenSets = [[], ...ALLERGENS.map((allergen) => [allergen]), [...ALLERGENS]];
      for (const city of CITIES) {
        for (const diet of DIETS) {
          for (const allergens of allergenSets) {
            const token = await userToken({ city, diet, allergens });
            const found = await find(token, "limit=50");
            const safe = dishes.filter((dish) => {
              const restaurant = restaurantOf.get(dish.restaurant_id)!;
              return (
                restaurant.city === city && restaurant.is_open && dietAllows(diet, dish) &&
                !dish.allergens.some((allergen) => (allergens as string[]).includes(allergen))
              );
            });
            const counted = found.restaurants.reduce((sum, r) => sum + r.matching_dish_count, 0);
            const label = `${city} ${diet} ${allergens}`;
            expect(counted, label).toBe(safe.length);
            const allowed = new Set(safe.map((dish) => dish.id));
            for (const dish of found.restaurants.flatMap((r) => r.dishes)) {
              expect(allowed.has(dish.id), `${label} ${dish.id}`).toBe(true);
            }
          }
        }
      }
    }, 120_000);

    test("the request can only tighten the profile, and hidden dishes are counted", async () => {
      const token = await userToken({ diet: "veg", allergens: ["dairy"] });
      const id = inCity("Bengaluru").find((r) => r.is_open)!.id;
      const shown = await menu(token, id, "diet=nonveg&exclude_allergens=Peanuts&exclude_allergens=wheat");
      const safe = dishesOf(id).filter(
        (dish) => dish.veg_type === "veg" && !dish.allergens.some((a) => ["dairy", "peanut", "gluten"].includes(a)),
      );
      expect(shown.dishes.map((dish) => dish.id)).toEqual(safe.map((dish) => dish.id).sort());
      expect(shown.hidden_unsafe_dishes).toBe(dishesOf(id).length - safe.length);
    });

    test("no restaurant description appears in any response", async () => {
      const token = await userToken();
      const texts: string[] = [];
      for (let page = 1; page <= 2; page++) {
        texts.push(JSON.stringify(await find(token, `limit=10&page=${page}&open_only=false`)));
      }
      for (const restaurant of inCity("Bengaluru")) {
        texts.push(JSON.stringify(await menu(token, restaurant.id)));
      }
      const all = texts.join();
      for (const restaurant of restaurants) expect(all).not.toContain(restaurant.description);
      expect(all).not.toContain("description");
    });
  });

  describe("filters", () => {
    async function allIds(token: string, query: string) {
      const found = await find(token, `limit=50&${query}`);
      return found.restaurants.map((restaurant) => restaurant.id).sort();
    }

    test("cuisine, rating and open", async () => {
      const token = await userToken();
      const expected = inCity("Bengaluru")
        .filter((r) => r.is_open && r.cuisine === "Biryani" && r.rating >= 4)
        .map((r) => r.id);
      expect(await allIds(token, "cuisine=biryani&min_rating=4")).toEqual(expected.sort());

      const pune = await userToken({ city: "Pune" });
      const everything = await find(pune, "limit=50&open_only=false");
      expect(everything.total).toBe(inCity("Pune").length);
      expect((await find(pune, "limit=50")).total).toBe(inCity("Pune").filter((r) => r.is_open).length);
      for (const r of everything.restaurants) expect(r.open_now).toBe(r.is_open);
    });

    test("price, budget, spice and delivery time apply to every dish shown", async () => {
      const token = await userToken();
      for (const [query, fits] of [
        ["max_price=200", (d: { price: number }) => d.price <= 200],
        ["max_total=150", (d: { price: number }) => d.price <= 150],
        ["min_spice_level=4", (d: { spice_level: number }) => d.spice_level >= 4],
        ["max_eta_minutes=30", (d: { eta_minutes: number }) => d.eta_minutes <= 30],
      ] as const) {
        const found = await find(token, `limit=50&${query}`);
        expect(found.total, query).toBeGreaterThan(0);
        expect(found.restaurants.flatMap((r) => r.dishes).every(fits), query).toBe(true);
      }
    });

    test("query matches part of a dish or restaurant name, in any case", async () => {
      const token = await userToken();
      const byDish = await find(token, "query=DOSA&limit=50");
      expect(byDish.total).toBeGreaterThan(0);
      // A match on the restaurant's name brings all of its dishes.
      for (const restaurant of byDish.restaurants) {
        if (restaurant.name.toLowerCase().includes("dosa")) continue;
        for (const dish of restaurant.dishes) expect(dish.name.toLowerCase()).toContain("dosa");
      }
      const open = inCity("Bengaluru").find((r) => r.is_open)!;
      const byName = await find(token, `query=${encodeURIComponent(open.name.toLowerCase())}`);
      const own = byName.restaurants.find((r) => r.id === open.id)!;
      expect(own.matching_dish_count).toBe(dishesOf(open.id).length);
    });
  });

  describe("sorting and pages", () => {
    test.each(["eta", "rating", "price", "name"])("by %s, pages join without overlap or gaps", async (sortBy) => {
      const token = await userToken();
      for (const order of ["asc", "desc"]) {
        const query = `sort_by=${sortBy}&sort_order=${order}`;
        const whole = await find(token, `${query}&limit=50`);
        const paged: typeof whole.restaurants = [];
        for (let page = 1; ; page++) {
          const result = await find(token, `${query}&limit=3&page=${page}`);
          paged.push(...result.restaurants);
          expect(result.total).toBe(whole.total);
          if (!result.has_more) break;
        }
        expect(paged).toEqual(whole.restaurants);

        const key = (r: (typeof paged)[number]) =>
          sortBy === "eta" ? r.eta_minutes
          : sortBy === "rating" ? r.rating
          : sortBy === "name" ? r.name
          : Math.min(...r.dishes.map((d) => d.price));
        // Price order is checked on the dishes shown, which include the extreme only when ascending.
        if (sortBy === "price" && order === "desc") continue;
        for (let i = 1; i < paged.length; i++) {
          const [a, b] = order === "asc" ? [paged[i - 1], paged[i]] : [paged[i], paged[i - 1]];
          expect(key(a) <= key(b), `${query} ${paged[i].id}`).toBe(true);
          if (key(paged[i - 1]) === key(paged[i])) expect(paged[i - 1].id < paged[i].id).toBe(true);
        }
      }
    });

    test("shows five dishes of each and counts them all", async () => {
      const found = await find(await userToken());
      expect(found).toMatchObject({ page: 1, limit: 10, has_more: true });
      for (const r of found.restaurants) {
        expect(r.dishes).toHaveLength(5);
        expect(r.matching_dish_count).toBe(dishesOf(r.id).length);
      }
    });
  });

  describe("delivery time", () => {
    test("is preparation plus travel at 20 km/h from saved coordinates", async () => {
      const token = await userToken();
      const restaurant = await database.db.restaurant.findFirstOrThrow({
        where: { city: "Bengaluru", is_open: true },
        include: { dishes: true },
      });
      // Standing at the restaurant, travel takes no time.
      const hash = hashToken(token);
      const { user_id } = await database.db.authToken.findUniqueOrThrow({ where: { token_hash: hash } });
      await database.db.profile.update({
        where: { user_id },
        data: { lat: restaurant.lat, lng: restaurant.lng },
      });
      const shown = await menu(token, restaurant.id);
      const prep = new Map(restaurant.dishes.map((dish) => [dish.id, dish.prep_minutes]));
      for (const dish of shown.dishes) expect(dish.eta_minutes).toBe(prep.get(dish.id));
      expect(shown.restaurant.eta_minutes).toBe(Math.min(...prep.values()));
    });
  });

  describe("menu and single dish", () => {
    test("another city, unknown ids and unsafe dishes are not found", async () => {
      const token = await userToken({ diet: "veg" });
      const elsewhere = inCity("Mumbai")[0].id;
      const meat = dishes.find((d) => d.veg_type === "nonveg" && restaurantOf.get(d.restaurant_id)!.city === "Bengaluru")!;
      for (const id of [elsewhere, "R999"]) {
        expect((await getMenu(request("/api", token), withId(id))).status).toBe(404);
      }
      for (const id of [meat.id, dishesOf(elsewhere)[0].id, "D9999"]) {
        expect((await getDish(request("/api", token), withId(id))).status).toBe(404);
      }
    });

    test("returns a safe dish exactly as in the data", async () => {
      const dish = dishes.find((d) => restaurantOf.get(d.restaurant_id)!.city === "Bengaluru")!;
      const response = await getDish(request("/api", await userToken()), withId(dish.id));
      const { eta_minutes, ...copy } = dishResponse.parse(await response.json()).dish;
      expect(eta_minutes).toBeGreaterThan(0);
      expect(copy).toEqual(sourceOf.get(dish.id));
    });

    test("a closed restaurant's menu is shown as closed", async () => {
      const shown = await menu(await userToken({ city: closed.city }), closed.id);
      expect(shown.restaurant).toMatchObject({ is_open: false, open_now: false });
      expect(shown.dishes.length).toBeGreaterThan(0);
    });
  });

  describe("bad requests", () => {
    test.each([
      "city=Kolkata",
      "city=Mumbai",
      "diet=keto",
      "exclude_allergens=sesame",
      "limit=51",
      "page=0",
      "max_price=abc",
      "sort_by=distance",
      "open_only=maybe",
      "page=1&page=2",
      "cusine=Biryani",
    ])("%s is refused", async (query) => {
      const response = await search(request(`/api/restaurants?${query}`, await userToken()));
      expect(response.status).toBe(422);
      expect((await response.json()).code).toBe("validation_error");
    });

    test("the profile's own city may be named, by an alias", async () => {
      expect((await find(await userToken(), "city=bangalore")).total).toBeGreaterThan(0);
    });

    test("all three need a token", async () => {
      const bare = new Request("http://localhost/api/restaurants");
      expect((await search(bare)).status).toBe(401);
      expect((await getMenu(bare, withId("R001"))).status).toBe(401);
      expect((await getDish(bare, withId("D0001"))).status).toBe(401);
    });
  });
});
