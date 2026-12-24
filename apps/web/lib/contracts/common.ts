import { z } from "zod";

// Objects are strict so that a misspelled or extra field is an error, not silently dropped.

export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export const ALLERGENS = [
  "dairy",
  "gluten",
  "soy",
  "peanut",
  "tree_nut",
  "egg",
  "shellfish",
] as const;

export const diet = z.enum(DIETS);
export const allergen = z.enum(ALLERGENS);
export const rupees = z.number().int().nonnegative();
export const timestamp = z.iso.datetime({ offset: true });
export const id = z.string().min(1);

// Each error code and the HTTP status it is returned with.
export const ERROR_STATUS = {
  validation_error: 422,
  unauthorized: 401,
  forbidden: 403,
  approval_required: 403,
  not_found: 404,
  email_taken: 409,
  diet_conflict: 409,
  allergen_conflict: 409,
  restaurant_closed: 409,
  different_city: 409,
  different_restaurant: 409,
  budget_exceeded: 409,
  cart_empty: 409,
  cart_changed: 409,
  total_changed: 409,
  confirmation_invalid: 409,
  confirmation_expired: 409,
  confirmation_used: 409,
  cancel_not_allowed: 409,
  rate_limited: 429,
  internal_error: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export const errorResponse = z.strictObject({
  code: z.enum(Object.keys(ERROR_STATUS) as [ErrorCode, ...ErrorCode[]]),
  message: z.string(),
  // Only with confirmation_used: the order that the confirmation already created.
  order_id: id.optional(),
});

export const pageQuery = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
};

export const pageInfo = {
  total: z.number().int().nonnegative(),
  page: z.number().int().min(1),
  limit: z.number().int().min(1),
  has_more: z.boolean(),
};
