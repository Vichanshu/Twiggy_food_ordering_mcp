// Whether a dish may be ordered, and the money limits. These are the safety
// rules: every API applies them in code, whatever the client or model says.

import type { ErrorCode } from "../contracts/common.ts";
import type { Allergen, City, Diet } from "./normalise.ts";

// Above this total the user must agree once more. Exactly this much does not.
export const CONSENT_THRESHOLD = 2000;

type Dish = {
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: Allergen[];
};

type Restaurant = { city: string; is_open: boolean; open_hours: string };

export type Eater = {
  city: City;
  diet: Diet;
  allergens: Allergen[];
  // Asked for this order only. They add to the profile and never replace it.
  orderDiet?: Diet;
  excludedAllergens?: Allergen[];
};

export function dietAllows(diet: Diet, dish: Dish): boolean {
  if (diet === "veg") return dish.veg_type === "veg";
  if (diet === "jain") return dish.veg_type === "veg" && dish.jain_friendly;
  if (diet === "eggetarian") return dish.veg_type !== "nonveg";
  return true;
}

/** Hours look like "18:00-02:00" and are in India time, which has no summer time. */
export function isWithinHours(openHours: string, now: Date): boolean {
  const [open, close] = openHours.split("-").map((time) => {
    const [hours, minutes] = time.split(":").map(Number);
    return hours * 60 + minutes;
  });
  const minuteNow = (now.getUTCHours() * 60 + now.getUTCMinutes() + 330) % (24 * 60);

  if (open < close) return minuteNow >= open && minuteNow < close;
  return minuteNow >= open || minuteNow < close; // open past midnight
}

// Off unless switched on: is_open alone decides availability by default.
export function openingHoursEnforced(): boolean {
  return process.env.ENFORCE_OPENING_HOURS === "true";
}

export function isOpenNow(restaurant: Restaurant, now = new Date()): boolean {
  if (!restaurant.is_open) return false; // no setting overrides this
  return !openingHoursEnforced() || isWithinHours(restaurant.open_hours, now);
}

/** Whether the dish is unsafe for this person, wherever and whenever it is sold. */
export function safetyProblem(dish: Dish, eater: Eater): ErrorCode | null {
  const diets = eater.orderDiet ? [eater.diet, eater.orderDiet] : [eater.diet];
  if (!diets.every((diet) => dietAllows(diet, dish))) return "diet_conflict";

  const avoided = [...eater.allergens, ...(eater.excludedAllergens ?? [])];
  if (dish.allergens.some((allergen) => avoided.includes(allergen))) return "allergen_conflict";

  return null;
}

/** The first rule the dish breaks for this person, or null if it may be ordered. */
export function dishProblem(
  dish: Dish,
  restaurant: Restaurant,
  eater: Eater,
  now = new Date(),
): ErrorCode | null {
  if (restaurant.city !== eater.city) return "different_city";
  if (!isOpenNow(restaurant, now)) return "restaurant_closed";
  return safetyProblem(dish, eater);
}

/** For hard limits (max_price, max_total, maximum ETA). No limit allows anything. */
export function withinLimit(value: number, limit?: number | null): boolean {
  return limit === undefined || limit === null || value <= limit;
}

// The profile budget is a preference, so this only decides whether to warn.
export function overProfileBudget(total: number, budget: number): boolean {
  return total > budget;
}

export function needsConsent(total: number): boolean {
  return total > CONSENT_THRESHOLD;
}
