import { z } from "zod";
import { id, rupees } from "./common";

export const suggestionsResponse = z.strictObject({
  city: z.string(),
  meal: z.enum(["breakfast", "lunch", "evening", "dinner", "late_night"]),
  // Null when the weather could not be had.
  weather: z.enum(["rainy", "hot", "cold", "mild"]).nullable(),
  dishes: z
    .array(
      z.strictObject({
        dish_id: id,
        name: z.string(),
        restaurant_id: id,
        restaurant_name: z.string(),
        price: rupees,
        eta_minutes: z.int().min(0),
      }),
    )
    .max(4),
});
