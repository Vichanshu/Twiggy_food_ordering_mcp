import { z } from "zod";
import { allergen, diet, id, pageInfo, pageQuery, rupees, timestamp, VEG_TYPES } from "./common";

// The most of one dish in a cart, for one request and for the resulting quantity.
export function maxItemQuantity(): number {
  const configured = process.env.MAX_ITEM_QUANTITY || 100;
  return z.coerce.number().int().positive().parse(configured);
}

const restaurantRef = z.strictObject({ id, name: z.string() });

const item = z.strictObject({
  dish_id: id,
  name: z.string(),
  veg_type: z.enum(VEG_TYPES),
  allergens: z.array(allergen),
  unit_price: rupees,
  quantity: z.number().int().positive(),
  line_total: rupees,
});

export const cartResponse = z.strictObject({
  version: z.number().int().nonnegative(),
  restaurant: restaurantRef.nullable(),
  items: z.array(item),
  total: rupees,
  eta_minutes: z.number().int().nonnegative().nullable(),
  // Restrictions stated for this order. They only tighten the profile.
  max_total: rupees.nullable(),
  max_eta_minutes: z.number().int().positive().nullable(),
  diet: diet.nullable(),
  excluded_allergens: z.array(allergen),
});

export const cartItemBody = z
  .strictObject({
    dish_id: id,
    // add: how many more to put in, 1 if left out. set: the new total, where 0 removes.
    quantity: z
      .number()
      .int()
      .min(0)
      .optional()
      .meta({ description: "Default 1 when adding. At most MAX_ITEM_QUANTITY, 100 by default" }),
    mode: z.enum(["add", "set"]).default("add"),
    diet: z.string().optional(),
    exclude_allergens: z.array(z.string()).optional(),
    max_total: z.number().int().positive().optional(),
    max_eta_minutes: z.number().int().positive().max(1440).optional(),
    reset: z.boolean().optional().meta({
      description:
        "Start a new order: clear the cart and its restrictions, then add this dish. " +
        "Use only when the user explicitly asks for a new order, never to swap a dish. " +
        "Profile restrictions are not affected.",
    }),
  })
  .refine((body) => body.mode === "add" || body.quantity !== undefined, {
    message: "mode set needs a quantity",
    path: ["quantity"],
  })
  .refine((body) => body.mode === "set" || body.quantity !== 0, {
    message: "quantity 0 removes an item and needs mode set",
    path: ["quantity"],
  })
  .refine((body) => !body.reset || body.quantity !== 0, {
    message: "reset starts a new order with a dish, so quantity cannot be 0",
    path: ["quantity"],
  })
  // A check rather than .max() so the limit is read when a request arrives.
  .refine((body) => (body.quantity ?? 1) <= maxItemQuantity(), {
    message: "quantity is above the limit for one dish",
    path: ["quantity"],
  })
  // The refinements about quantity, as JSON Schema for OpenAPI.
  .meta({
    if: { required: ["mode"], properties: { mode: { const: "set" } } },
    then: { required: ["quantity"] },
    else: { properties: { quantity: { minimum: 1 } } },
    allOf: [
      {
        if: { required: ["reset"], properties: { reset: { const: true } } },
        then: { properties: { quantity: { minimum: 1 } } },
      },
    ],
  })
  .transform((body) => ({ ...body, quantity: body.quantity ?? 1 }));

export const previewBody = z
  .strictObject({
    max_total: z.number().int().positive().optional(),
    exclude_allergens: z.array(z.string()).optional(),
    acknowledged_total: rupees.optional(),
    cart_version: z.number().int().nonnegative().optional(),
  })
  .refine(
    (body) => (body.acknowledged_total === undefined) === (body.cart_version === undefined),
    { message: "acknowledged_total and cart_version go together", path: ["cart_version"] },
  )
  .meta({
    dependentRequired: {
      acknowledged_total: ["cart_version"],
      cart_version: ["acknowledged_total"],
    },
  });

export const previewResponse = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("ready"),
    confirmation_id: id,
    expires_at: timestamp,
    cart_version: z.number().int().nonnegative(),
    restaurant: restaurantRef,
    items: z.array(item),
    total: rupees,
    eta_minutes: z.number().int().nonnegative(),
    address: z.string().nullable(),
    warnings: z.array(z.string()),
  }),
  z.strictObject({
    status: z.literal("consent_required"),
    cart_version: z.number().int().nonnegative(),
    total: rupees,
    threshold: rupees,
  }),
]);

export const placeOrderBody = z.strictObject({ confirmation_id: id });

const orderStatus = z.enum([
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
]);

export const orderResponse = z.strictObject({
  id,
  status: orderStatus,
  restaurant: restaurantRef,
  items: z.array(item),
  total: rupees,
  eta_minutes: z.number().int().nonnegative(),
  placed_at: timestamp,
  timeline: z.array(z.strictObject({ status: orderStatus, at: timestamp })),
});

export const orderPageQuery = z.strictObject({
  ...pageQuery,
  // Leaves out group orders, which hold other people's choices.
  personal_only: z.literal("true").optional(),
});

export const orderListResponse = z.strictObject({
  orders: z.array(orderResponse),
  ...pageInfo,
});

export const consentBody = z.strictObject({
  total: rupees,
  cart_version: z.number().int().nonnegative(),
});

export const consentResponse = z.strictObject({ consent_id: id, expires_at: timestamp });

export const approveBody = z.strictObject({ confirmation_id: id });

export const approveResponse = z.strictObject({
  approval_id: id,
  confirmation_id: id,
  expires_at: timestamp,
});
