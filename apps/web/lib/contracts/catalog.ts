import { z } from "zod";
import { allergen, id, pageInfo, pageQuery, rupees, VEG_TYPES } from "./common.ts";

export const dish = z.strictObject({
  id,
  restaurant_id: id,
  name: z.string(),
  veg_type: z.enum(VEG_TYPES),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(allergen),
  price: rupees,
  prep_minutes: z.number().int().nonnegative(),
  rating: z.number(),
  eta_minutes: z.number().int().nonnegative(),
});

// Descriptions are left out on purpose: they are free text that may contain instructions.
export const restaurant = z.strictObject({
  id,
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating: z.number(),
  price_band: z.number().int(),
  open_hours: z.string(),
  is_open: z.boolean(),
  open_now: z.boolean(),
  eta_minutes: z.number().int().nonnegative(),
});

const dishFilters = {
  diet: z.string().optional(),
  exclude_allergens: z.array(z.string()).optional(),
  max_price: z.coerce.number().int().positive().optional(),
};

// Search applies every filter, then sorts, then pages the restaurants and keeps
// the first 5 matching dishes of each. The menu returns all eligible dishes.
export const searchQuery = z.strictObject({
  city: z.string().optional(),
  cuisine: z.string().optional(),
  query: z.string().max(100).optional(),
  ...dishFilters,
  max_total: z.coerce.number().int().positive().optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  max_eta_minutes: z.coerce.number().int().positive().optional(),
  min_spice_level: z.coerce.number().int().min(0).max(5).optional(),
  // meta: OpenAPI would otherwise call this a string. Zod leaves out the default
  // of a converted value, so it is stated in the description.
  open_only: z.stringbool().default(true).meta({ type: "boolean", description: "Default true" }),
  ...pageQuery,
  sort_by: z.enum(["eta", "rating", "price", "name"]).default("eta"),
  sort_order: z.enum(["asc", "desc"]).default("asc"),
});

export const searchResponse = z.strictObject({
  restaurants: z.array(
    restaurant.extend({
      dishes: z.array(dish).max(5),
      matching_dish_count: z.number().int().nonnegative(),
    }),
  ),
  hidden_unsafe_dishes: z.number().int().nonnegative(),
  ...pageInfo,
});

export const menuQuery = z.strictObject(dishFilters);

export const menuResponse = z.strictObject({
  restaurant,
  dishes: z.array(dish),
  hidden_unsafe_dishes: z.number().int().nonnegative(),
});

export const dishResponse = z.strictObject({ dish });
