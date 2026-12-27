import { z } from "zod";
import { allergen, id, rupees, timestamp, VEG_TYPES } from "./common";
import { maxItemQuantity } from "./orders";

export const joinBody = z.strictObject({ token: z.string().min(1).max(100) });

export const groupItemBody = z.strictObject({
  dish_id: id,
  quantity: z.int().min(0).refine((n) => n <= maxItemQuantity(), "too many"),
  // The owner may remove another person's dish. Left out, it is the caller's own.
  member_id: id.optional(),
});

export const groupPreviewBody = z.strictObject({
  // The group version on screen: a preview never covers dishes the owner has not seen.
  version: z.int().min(0),
  // Sent back to agree to a total above the consent threshold.
  acknowledged_total: rupees.optional(),
});

export const groupPlaceBody = z.strictObject({ confirmation_id: id });

const restaurant = z.strictObject({ id, name: z.string() });

export const groupView = z.strictObject({
  id,
  status: z.enum(["open", "ordered", "ended"]),
  is_owner: z.boolean(),
  restaurant,
  expires_at: timestamp,
  version: z.int().min(0),
  members: z.array(
    z.strictObject({
      id,
      name: z.string(),
      you: z.boolean(),
      owner: z.boolean(),
      items: z.array(
        z.strictObject({
          dish_id: id,
          name: z.string(),
          allergens: z.array(allergen),
          quantity: z.int().min(1),
          line_total: rupees,
        }),
      ),
    }),
  ),
  total: rupees,
});

export const currentGroupResponse = z.strictObject({ group: groupView.nullable() });

/** The invitation is shown once: only its hash is kept. */
export const groupLinkResponse = z.strictObject({ group_id: id, token: z.string() });

export const joinResponse = z.strictObject({ group_id: id });

export const groupMenuResponse = z.strictObject({
  dishes: z.array(
    z.strictObject({
      id,
      name: z.string(),
      veg_type: z.enum(VEG_TYPES),
      allergens: z.array(allergen),
      price: rupees,
    }),
  ),
  hidden_unsafe_dishes: z.int().min(0),
});

export const groupPreviewResponse = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("consent_required"), total: rupees, threshold: rupees }),
  z.strictObject({
    status: z.literal("ready"),
    confirmation_id: id,
    expires_at: timestamp,
    total: rupees,
    eta_minutes: z.int().min(0),
    address: z.string().nullable(),
    warnings: z.array(z.string()),
  }),
]);
