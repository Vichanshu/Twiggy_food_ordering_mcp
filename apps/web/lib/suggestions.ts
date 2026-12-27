// A few dishes that suit the time and weather, each one this user may order now.
import { loadCity } from "@/lib/catalog";
import { getDb } from "@/lib/db";
import { findProfile } from "@/lib/profile";
import { isOpenNow, safetyProblem } from "@/lib/rules/dish-rules";
import { deliveryPoint } from "@/lib/rules/eta";
import { dishWords, mealAt } from "@/lib/rules/moment";
import type { City } from "@/lib/rules/normalise";
import { cityWeather } from "@/lib/weather";

const HOW_MANY = 4;

export async function suggestions(userId: string) {
  const profile = await findProfile(userId);
  const restaurants = await loadCity(profile);
  // The city's middle, not the user's saved location.
  const centre = deliveryPoint({ city: profile.city }, restaurants);
  const weather = await cityWeather(profile.city, centre);
  const meal = mealAt(new Date());

  // Restrictions already stated for this cart count too, or adding would be refused.
  const cart = await getDb().cart.findUnique({ where: { user_id: userId } });
  const eater = {
    city: profile.city as City,
    diet: profile.diet,
    allergens: profile.allergens,
    orderDiet: cart?.diet ?? undefined,
    excludedAllergens: cart?.excluded_allergens,
  };
  const available = restaurants
    .filter((restaurant) => isOpenNow(restaurant))
    .flatMap((restaurant) =>
      restaurant.dishes
        .filter((dish) => dish.price <= profile.budget && !safetyProblem(dish, eater))
        .map((dish) => ({ ...dish, restaurant_name: restaurant.name })),
    )
    // Best rated first, then quickest. The id settles ties.
    .sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes || a.id.localeCompare(b.id));

  // One dish for each word, so the list is varied.
  const picked: typeof available = [];
  for (const word of dishWords(meal, weather)) {
    const dish = available.find(
      (found) =>
        found.name.toLowerCase().includes(word.toLowerCase()) &&
        !picked.some((other) => other.name === found.name),
    );
    if (dish) picked.push(dish);
    if (picked.length === HOW_MANY) break;
  }

  return {
    city: profile.city,
    meal,
    weather,
    dishes: picked.map((dish) => ({
      dish_id: dish.id,
      name: dish.name,
      restaurant_id: dish.restaurant_id,
      restaurant_name: dish.restaurant_name,
      price: dish.price,
      eta_minutes: dish.eta_minutes,
    })),
  };
}
