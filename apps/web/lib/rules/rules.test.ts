import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ALLERGENS, DIETS, VEG_TYPES } from "../contracts/common.ts";
import {
  type Eater,
  dietAllows,
  dishProblem,
  isOpenNow,
  isWithinHours,
  needsConsent,
  overProfileBudget,
  withinLimit,
} from "./dish-rules.ts";
import { deliveryPoint, etaMinutes, travelMinutes } from "./eta.ts";
import { CITIES, normaliseAllergens, normaliseCity, normaliseDiet } from "./normalise.ts";

afterEach(() => vi.unstubAllEnvs());

/** A time written in India time. */
const ist = (time: string) => new Date(`2026-01-15T${time}:00+05:30`);

describe("normalising words", () => {
  test.each([
    ["veg", "veg"],
    [" Vegetarian ", "veg"],
    ["JAIN", "jain"],
    ["Eggetarian", "eggetarian"],
    ["nonveg", "nonveg"],
    ["Non-Veg", "nonveg"],
    ["non_veg", "nonveg"],
    ["non   vegetarian", "nonveg"],
  ])("diet %s is %s", (word, diet) => {
    expect(normaliseDiet(word)).toEqual({ ok: true, value: diet });
  });

  test.each([
    ["dairy", ["dairy"]],
    ["Milk", ["dairy"]],
    ["LACTOSE", ["dairy"]],
    ["gluten", ["gluten"]],
    ["wheat", ["gluten"]],
    ["soy", ["soy"]],
    [" Soya ", ["soy"]],
    ["peanut", ["peanut"]],
    ["peanuts", ["peanut"]],
    ["groundnut", ["peanut"]],
    ["Groundnuts", ["peanut"]],
    ["tree_nut", ["tree_nut"]],
    ["Tree Nuts", ["tree_nut"]],
    ["tree-nut", ["tree_nut"]],
    ["nut", ["peanut", "tree_nut"]],
    ["nuts", ["peanut", "tree_nut"]],
    ["egg", ["egg"]],
    ["eggs", ["egg"]],
    ["shellfish", ["shellfish"]],
    ["prawn", ["shellfish"]],
    ["prawns", ["shellfish"]],
    ["shrimp", ["shellfish"]],
    ["shrimps", ["shellfish"]],
    ["crab", ["shellfish"]],
    ["crabs", ["shellfish"]],
  ])("allergen %s is %j", (word, allergens) => {
    expect(normaliseAllergens([word])).toEqual({ ok: true, value: allergens });
  });

  test("the same allergen said twice appears once", () => {
    expect(normaliseAllergens(["peanut", "nuts"])).toEqual({
      ok: true,
      value: ["peanut", "tree_nut"],
    });
  });

  test.each([
    ["Bengaluru", "Bengaluru"],
    ["bangalore", "Bengaluru"],
    ["BOMBAY", "Mumbai"],
    ["Madras", "Chennai"],
    ["Poona", "Pune"],
    ["new  delhi", "Delhi"],
    ["Hyderabad", "Hyderabad"],
  ])("city %s is %s", (word, city) => {
    expect(normaliseCity(word)).toEqual({ ok: true, value: city });
  });

  test("an unknown allergen is refused, never dropped from the list", () => {
    const result = normaliseAllergens(["peanut", "sesame", "fish"]);
    expect(result).toEqual({
      ok: false,
      error: { code: "validation_error", message: expect.stringContaining("sesame, fish") },
    });
    expect(result).not.toHaveProperty("value");
  });

  test.each(["vegan", "keto", "", "constructor", "__proto__"])("unknown word %j", (word) => {
    expect(normaliseDiet(word).ok).toBe(false);
    expect(normaliseAllergens([word]).ok).toBe(false);
    expect(normaliseCity(word).ok).toBe(false);
  });

  test("a nearby town is not the city", () => {
    expect(normaliseCity("Gurgaon").ok).toBe(false);
  });
});

const dish = (veg_type: (typeof VEG_TYPES)[number], jain_friendly = false) => ({
  veg_type,
  jain_friendly,
  allergens: [],
});
const restaurant = { city: "Pune", is_open: true, open_hours: "10:00-23:00" };
const eater: Eater = { city: "Pune", diet: "nonveg", allergens: [] };

describe("diet", () => {
  const dishes = [dish("veg", true), dish("veg"), dish("egg"), dish("nonveg")];

  test.each([
    ["veg", [true, true, false, false]],
    ["jain", [true, false, false, false]],
    ["eggetarian", [true, true, true, false]],
    ["nonveg", [true, true, true, true]],
  ] as const)("%s", (diet, allowed) => {
    expect(dishes.map((item) => dietAllows(diet, item))).toEqual(allowed);
  });

  test("jain needs a vegetarian dish even if it is marked jain friendly", () => {
    expect(dietAllows("jain", dish("egg", true))).toBe(false);
  });

  test("an order diet only tightens the profile diet", () => {
    const veg: Eater = { ...eater, diet: "veg", orderDiet: "nonveg" };
    expect(dishProblem(dish("nonveg"), restaurant, veg)).toBe("diet_conflict");
    expect(dishProblem(dish("veg"), restaurant, { ...eater, orderDiet: "jain" })).toBe(
      "diet_conflict",
    );
  });
});

describe("allergens, city and availability", () => {
  const peanut = { ...dish("veg"), allergens: ["peanut" as const] };

  test("profile and order exclusions both apply", () => {
    expect(dishProblem(peanut, restaurant, { ...eater, allergens: ["peanut"] })).toBe(
      "allergen_conflict",
    );
    const both: Eater = { ...eater, allergens: ["dairy"], excludedAllergens: ["peanut"] };
    expect(dishProblem(peanut, restaurant, both)).toBe("allergen_conflict");
    expect(dishProblem(peanut, restaurant, eater)).toBeNull();
  });

  test("another city is refused", () => {
    expect(dishProblem(peanut, restaurant, { ...eater, city: "Delhi" })).toBe("different_city");
  });

  test("a closed restaurant is refused at any hour, with or without the setting", () => {
    const closed = { ...restaurant, is_open: false };
    expect(dishProblem(peanut, closed, eater, ist("12:00"))).toBe("restaurant_closed");
    vi.stubEnv("ENFORCE_OPENING_HOURS", "true");
    expect(isOpenNow(closed, ist("12:00"))).toBe(false);
  });

  test("hours are ignored by default and enforced when switched on", () => {
    expect(isOpenNow(restaurant, ist("03:00"))).toBe(true);
    vi.stubEnv("ENFORCE_OPENING_HOURS", "true");
    expect(isOpenNow(restaurant, ist("03:00"))).toBe(false);
    expect(dishProblem(peanut, restaurant, eater, ist("03:00"))).toBe("restaurant_closed");
    expect(dishProblem(peanut, restaurant, eater, ist("12:00"))).toBeNull();
  });

  test.each([
    ["10:00-23:00", "09:59", false],
    ["10:00-23:00", "10:00", true],
    ["10:00-23:00", "22:59", true],
    ["10:00-23:00", "23:00", false],
    ["18:00-02:00", "17:59", false],
    ["18:00-02:00", "18:00", true],
    ["18:00-02:00", "00:00", true],
    ["18:00-02:00", "01:59", true],
    ["18:00-02:00", "02:00", false],
  ])("hours %s at %s IST: %s", (hours, time, open) => {
    expect(isWithinHours(hours, ist(time))).toBe(open);
  });
});

describe("money and limits", () => {
  test("consent is needed only strictly above 2000", () => {
    expect(needsConsent(2000)).toBe(false);
    expect(needsConsent(2001)).toBe(true);
  });

  test("a hard limit includes its own value", () => {
    expect(withinLimit(300, 300)).toBe(true);
    expect(withinLimit(301, 300)).toBe(false);
    expect(withinLimit(301)).toBe(true);
    expect(withinLimit(301, null)).toBe(true);
  });

  test("the profile budget is passed only above its value", () => {
    expect(overProfileBudget(500, 500)).toBe(false);
    expect(overProfileBudget(501, 500)).toBe(true);
  });
});

describe("delivery time", () => {
  const places = [
    { city: "Pune", lat: 18.5, lng: 73.8 },
    { city: "Pune", lat: 18.6, lng: 73.9 },
    { city: "Delhi", lat: 28.6, lng: 77.2 },
  ];

  test("saved coordinates are used, otherwise the city's middle", () => {
    expect(deliveryPoint({ city: "Pune", lat: 0, lng: 0 }, places)).toEqual({
      lat: 0,
      lng: 0,
      source: "saved",
    });
    for (const profile of [{ city: "Pune" }, { city: "Pune", lat: 18.5, lng: null }]) {
      const point = deliveryPoint(profile, places);
      expect(point.source).toBe("city_centre");
      expect(point.lat).toBeCloseTo(18.55);
      expect(point.lng).toBeCloseTo(73.85);
    }
  });

  test("travel is the straight line at 20 km/h", () => {
    // One degree of latitude is 111.19 km.
    expect(travelMinutes({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(333.6, 1);
    expect(travelMinutes(places[0], places[0])).toBe(0);
  });

  test("the slowest dish counts, rounded up once", () => {
    expect(etaMinutes([10], 5.2)).toBe(16);
    expect(etaMinutes([10, 25, 25], 5.2)).toBe(31);
    expect(etaMinutes([], 5.2)).toBeNull();
    expect(withinLimit(etaMinutes([10], 20)!, 30)).toBe(true);
    expect(withinLimit(etaMinutes([10], 20.1)!, 30)).toBe(false);
  });
});

describe("the real dataset is understood", () => {
  const read = (file: string) =>
    JSON.parse(
      readFileSync(new URL(`../../../../data/twiggy_genie_v1/${file}`, import.meta.url), "utf8"),
    );
  const restaurants: (typeof restaurant & { lat: number; lng: number })[] =
    read("restaurants.json");
  const dishes: ReturnType<typeof dish>[] = read("dishes.json");
  const unique = <T>(values: T[]) => [...new Set(values)].sort();

  test("cities, veg types and allergens are the ones the rules know", () => {
    expect(unique(restaurants.map((r) => r.city))).toEqual(unique([...CITIES]));
    expect(unique(dishes.map((d) => d.veg_type))).toEqual(unique([...VEG_TYPES]));
    expect(unique(dishes.flatMap((d) => d.allergens))).toEqual(unique([...ALLERGENS]));
  });

  test("every profile in the sample intents is accepted", () => {
    for (const { profile } of read("intents.json")) {
      expect(normaliseDiet(profile.diet).ok).toBe(true);
      expect(normaliseCity(profile.city).ok).toBe(true);
      expect(normaliseAllergens(profile.allergens).ok).toBe(true);
    }
    expect(DIETS.every((diet) => normaliseDiet(diet).ok)).toBe(true);
  });

  test("all opening hours are well formed", () => {
    for (const { open_hours } of restaurants) {
      expect(open_hours).toMatch(/^\d\d:\d\d-\d\d:\d\d$/);
    }
  });
});
