// Search, menu and dish lookups. A city has about 500 dishes, so they are loaded
// and filtered here with the same safety rules that ordering uses.
import type { z } from "zod";
import type { Profile } from "@/generated/prisma/client";
import { apiError } from "@/lib/api";
import type { Identity } from "@/lib/auth/tokens";
import type { blockedDishesQuery } from "@/lib/contracts/chat";
import type { menuQuery, searchQuery } from "@/lib/contracts/catalog";
import { getDb } from "@/lib/db";
import { chatExceptions, findProfile, requireValue } from "@/lib/profile";
import { type Eater, isOpenNow, safetyProblem, withinLimit } from "@/lib/rules/dish-rules";
import { deliveryPoint, etaMinutes, travelMinutes } from "@/lib/rules/eta";
import { type City, normaliseAllergens, normaliseCity, normaliseDiet } from "@/lib/rules/normalise";

// The free-text description is never selected: it may carry instructions.
const RESTAURANT_FIELDS = {
  id: true,
  name: true,
  city: true,
  cuisine: true,
  rating: true,
  price_band: true,
  open_hours: true,
  is_open: true,
  lat: true,
  lng: true,
  dishes: {
    select: {
      id: true,
      restaurant_id: true,
      name: true,
      veg_type: true,
      jain_friendly: true,
      spice_level: true,
      allergens: true,
      price: true,
      prep_minutes: true,
      rating: true,
    },
  },
} as const;

const DISHES_PER_RESULT = 5;

/** The restaurants of the user's city, each dish with its delivery time to them. */
export async function loadCity(profile: Profile) {
  const restaurants = await getDb().restaurant.findMany({
    where: { city: profile.city },
    select: RESTAURANT_FIELDS,
  });
  const to = deliveryPoint(profile, restaurants);
  return restaurants.map((restaurant) => {
    const travel = travelMinutes(restaurant, to);
    const dishes = restaurant.dishes.map((dish) => ({
      ...dish,
      eta_minutes: etaMinutes([dish.prep_minutes], travel)!,
    }));
    return { ...restaurant, dishes };
  });
}

type LoadedRestaurant = Awaited<ReturnType<typeof loadCity>>[number];
type LoadedDish = LoadedRestaurant["dishes"][number];

function eaterFor(profile: Profile, query: { diet?: string; exclude_allergens?: string[] }): Eater {
  return {
    city: profile.city as City,
    diet: profile.diet,
    allergens: profile.allergens,
    orderDiet: query.diet === undefined ? undefined : requireValue(normaliseDiet(query.diet)),
    excludedAllergens: requireValue(normaliseAllergens(query.exclude_allergens ?? [])),
  };
}

// A restaurant is as fast as its fastest dish.
const fastest = (dishes: LoadedDish[]) => Math.min(...dishes.map((dish) => dish.eta_minutes));

function restaurantView(restaurant: LoadedRestaurant, etaMinutesShown: number) {
  const { id, name, city, cuisine, rating, price_band, open_hours, is_open } = restaurant;
  return {
    id,
    name,
    city,
    cuisine,
    rating,
    price_band,
    open_hours,
    is_open,
    open_now: isOpenNow(restaurant),
    eta_minutes: etaMinutesShown,
  };
}

type SortBy = "eta" | "rating" | "price" | "name";

/** Sorts by the key in the asked order. Equal keys always go by id. */
function sorted<T extends { id: string }>(
  items: T[],
  key: (item: T) => number | string,
  order: "asc" | "desc",
): T[] {
  const compare = (a: number | string, b: number | string) => (a < b ? -1 : a > b ? 1 : 0);
  const direction = order === "asc" ? 1 : -1;
  return items.toSorted((a, b) => direction * compare(key(a), key(b)) || compare(a.id, b.id));
}

const dishKey = (sortBy: SortBy) => (dish: LoadedDish) =>
  ({ eta: dish.eta_minutes, price: dish.price, rating: dish.rating, name: dish.name })[sortBy];

/** Every word of `words` is in `text`, so "butter paneer" finds "Paneer Butter Masala". */
function contains(text: string, words: string) {
  const lower = text.toLowerCase();
  const each = words.toLowerCase().split(/\s+/).filter(Boolean);
  // Only spaces: matched as typed, not treated as a search for everything.
  if (each.length === 0) return lower.includes(words);
  return each.every((word) => lower.includes(word));
}

export async function searchRestaurants(profile: Profile, query: z.output<typeof searchQuery>) {
  if (query.city !== undefined && requireValue(normaliseCity(query.city)) !== profile.city) {
    throw apiError(
      "validation_error",
      `Search is limited to your profile city, ${profile.city}. Change it in your profile to order elsewhere.`,
    );
  }
  const eater = eaterFor(profile, query);
  const words = query.query;
  const cuisine = query.cuisine?.trim().toLowerCase();
  let hidden = 0;

  const matches = (await loadCity(profile)).flatMap((restaurant) => {
    if (query.open_only && !isOpenNow(restaurant)) return [];
    if (cuisine !== undefined && restaurant.cuisine.toLowerCase() !== cuisine) return [];
    if (restaurant.rating < (query.min_rating ?? 0)) return [];

    const nameMatches = words === undefined || contains(restaurant.name, words);
    const wanted = restaurant.dishes.filter(
      (dish) =>
        (nameMatches || contains(dish.name, words)) &&
        withinLimit(dish.price, query.max_price) &&
        // One portion must fit the order budget; the cart checks the real total.
        withinLimit(dish.price, query.max_total) &&
        withinLimit(dish.eta_minutes, query.max_eta_minutes) &&
        dish.spice_level >= (query.min_spice_level ?? 0),
    );
    // Safety comes last, so the hidden count is of dishes the user asked for.
    const dishes = wanted.filter((dish) => !safetyProblem(dish, eater));
    hidden += wanted.length - dishes.length;
    return dishes.length === 0 ? [] : [{ ...restaurant, dishes }];
  });

  const restaurantKey = (restaurant: LoadedRestaurant) =>
    ({
      eta: fastest(restaurant.dishes),
      price: Math.min(...restaurant.dishes.map((dish) => dish.price)),
      rating: restaurant.rating,
      name: restaurant.name,
    })[query.sort_by];
  const start = (query.page - 1) * query.limit;
  const page = sorted(matches, restaurantKey, query.sort_order).slice(start, start + query.limit);

  return {
    restaurants: page.map((restaurant) => ({
      ...restaurantView(restaurant, fastest(restaurant.dishes)),
      dishes: sorted(restaurant.dishes, dishKey(query.sort_by), query.sort_order).slice(
        0,
        DISHES_PER_RESULT,
      ),
      matching_dish_count: restaurant.dishes.length,
    })),
    hidden_unsafe_dishes: hidden,
    total: matches.length,
    page: query.page,
    limit: query.limit,
    has_more: start + page.length < matches.length,
  };
}

/** Another city's restaurant is reported as not found. A closed one is shown. */
export async function getMenu(
  profile: Profile,
  restaurantId: string,
  query: z.output<typeof menuQuery>,
) {
  const eater = eaterFor(profile, query);
  const restaurant = (await loadCity(profile)).find((found) => found.id === restaurantId);
  if (!restaurant) throw apiError("not_found", "No such restaurant in your city");

  const wanted = restaurant.dishes.filter((dish) => withinLimit(dish.price, query.max_price));
  const dishes = wanted.filter((dish) => !safetyProblem(dish, eater));

  return {
    restaurant: restaurantView(restaurant, fastest(dishes.length ? dishes : restaurant.dishes)),
    dishes: sorted(dishes, (dish) => dish.id, "asc"),
    hidden_unsafe_dishes: wanted.length - dishes.length,
  };
}

/** A dish that is unsafe for the user, or from another city, is not found. */
export async function getDish(profile: Profile, dishId: string) {
  const eater = eaterFor(profile, {});
  const dish = (await loadCity(profile))
    .flatMap((restaurant) => restaurant.dishes)
    .find((found) => found.id === dishId);
  if (!dish || safetyProblem(dish, eater)) throw apiError("not_found", "No such dish for you");
  return { dish };
}

/**
 * What this chat currently avoids, and which dishes of that name it hides. It
 * lets Genie name the exact allergen before asking to allow it.
 */
export async function blockedDishes(
  identity: Identity,
  query: z.output<typeof blockedDishesQuery>,
) {
  const stated = requireValue(normaliseAllergens(query.exclude_allergens ?? []));
  const db = getDb();
  const profile = await findProfile(identity.userId);
  const chat = await chatExceptions(db, identity.userId, identity.conversationId);
  const cart = await db.cart.findUnique({ where: { user_id: identity.userId } });
  const fromProfile = profile.allergens.filter((a) => !chat.allowed_allergens.includes(a));
  const blocked = [
    ...new Set([...fromProfile, ...(cart?.excluded_allergens ?? []), ...stated]),
  ];

  const name = query.dish_name?.trim();
  const dishes = !name
    ? []
    : (await loadCity(profile)).flatMap((restaurant) =>
        restaurant.dishes.flatMap((dish) => {
          const blocked_by = dish.allergens.filter((a) => blocked.includes(a));
          if (blocked_by.length === 0 || !contains(dish.name, name)) return [];
          return [{ name: dish.name, restaurant_name: restaurant.name, blocked_by }];
        }),
      );
  // Fewest allergens first, so the least has to be allowed.
  dishes.sort((a, b) => a.blocked_by.length - b.blocked_by.length);
  return { blocked, dishes: dishes.slice(0, 5) };
}
