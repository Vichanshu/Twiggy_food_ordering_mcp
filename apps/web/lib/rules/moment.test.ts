import { describe, expect, test } from "vitest";
import { dishWords, mealAt, weatherKind } from "./moment";

describe("meal by the time in India", () => {
  test.each([
    ["00:29", "late_night"], // 05:59 IST
    ["00:30", "breakfast"], // 06:00
    ["05:29", "breakfast"], // 10:59
    ["05:30", "lunch"], // 11:00
    ["10:30", "evening"], // 16:00
    ["13:30", "dinner"], // 19:00
    ["17:30", "late_night"], // 23:00
    ["18:30", "late_night"], // 00:00
  ])("%s UTC is %s", (utc, meal) => {
    expect(mealAt(new Date(`2026-12-27T${utc}:00Z`))).toBe(meal);
  });
});

test("weather codes and temperatures", () => {
  for (const code of [51, 67, 80, 82, 95, 99]) expect(weatherKind(code, 35)).toBe("rainy");
  expect(weatherKind(0, 32)).toBe("hot");
  expect(weatherKind(3, 18)).toBe("cold");
  expect(weatherKind(0, 25)).toBe("mild");
  // Snow is not rain.
  expect(weatherKind(71, 0)).toBe("cold");
});

test("the weather's dishes come before the meal's", () => {
  expect(dishWords("lunch", "rainy")[0]).toBe("Medu Vada");
  expect(dishWords("lunch", null)[0]).toBe("Thali");
  const words = dishWords("evening", "rainy");
  expect(new Set(words).size).toBe(words.length);
});
