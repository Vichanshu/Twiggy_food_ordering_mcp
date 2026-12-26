import { z } from "zod";
import { allergen, errorResponse, id, rupees, timestamp } from "./common";
import { cartResponse, orderResponse, previewResponse } from "./orders";

const conversation = z.strictObject({
  id,
  title: z.string().nullable(),
  created_at: timestamp,
});

export const conversationResponse = conversation;

export const genieContextResponse = z.strictObject({
  user: z.strictObject({ id }),
  conversation_id: id,
  allow_nonveg: z.boolean(),
  allowed_allergens: z.array(allergen),
});

export const allowAllergensBody = z.strictObject({
  allergens: z.array(allergen).min(1),
  // The exclusions stated in the chat, in the user's words.
  exclude_allergens: z.array(z.string()).default([]),
});

export const allowAllergensResponse = z.strictObject({
  allowed_allergens: z.array(allergen),
  exclude_allergens: z.array(allergen),
});

export const blockedDishesQuery = z.strictObject({
  dish_name: z.string().max(100).optional(),
  exclude_allergens: z.array(z.string()).optional(),
});

export const blockedDishesResponse = z.strictObject({
  blocked: z.array(allergen),
  dishes: z.array(
    z.strictObject({
      name: z.string(),
      restaurant_name: z.string(),
      blocked_by: z.array(allergen),
    }),
  ),
});

export const allowNonvegResponse = z.strictObject({ allow_nonveg: z.literal(true) });

export const openQuestionBody = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("consent"),
    cart_version: z.number().int().nonnegative(),
    total: rupees,
  }),
  z.strictObject({ type: z.literal("confirmation"), confirmation_id: id }),
]);

export const openQuestionResponse = z.strictObject({ question_id: id, expires_at: timestamp });

export const closeQuestionResponse = z.strictObject({ closed: z.boolean() });

export const conversationListResponse = z.strictObject({
  conversations: z.array(conversation),
});

// Each approval question has its own question_id. It only says which question is
// being answered: it is not the confirmation id, and replaces no other check.
const consentGate = z.strictObject({
  type: z.literal("consent_required"),
  question_id: id,
  expires_at: timestamp,
  total: rupees,
  cart_version: z.number().int().nonnegative(),
});

// The browser never receives the confirmation id: its Confirm button sends an action.
const confirmationGate = z.strictObject({
  type: z.literal("confirmation_required"),
  question_id: id,
  summary: previewResponse.options[0].omit({ status: true, confirmation_id: true }),
});

export const conversationDetailResponse = conversation.extend({
  messages: z.array(
    z.strictObject({ role: z.enum(["user", "assistant"]), content: z.string() }),
  ),
  pending: z.discriminatedUnion("type", [consentGate, confirmationGate]).nullable(),
});

export const chatBody = z.union([
  // question_id names the question on screen, so a late answer cannot take another.
  z.strictObject({
    conversation_id: id,
    message: z.string().min(1).max(2000),
    question_id: id.optional(),
  }),
  z.strictObject({
    conversation_id: id,
    action: z.enum(["consent", "confirm", "reject"]),
    question_id: id,
  }),
]);

export const chatEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("token"), text: z.string() }),
  z.strictObject({
    type: z.literal("tool_call"),
    id,
    name: z.string(),
    arguments: z.record(z.string(), z.unknown()),
  }),
  z.strictObject({
    type: z.literal("tool_result"),
    id,
    name: z.string(),
    ok: z.boolean(),
    summary: z.string(),
  }),
  z.strictObject({ type: z.literal("cart"), cart: cartResponse }),
  consentGate,
  confirmationGate,
  z.strictObject({ type: z.literal("order_placed"), order: orderResponse }),
  z.strictObject({ type: z.literal("error"), error: errorResponse }),
  z.strictObject({ type: z.literal("done") }),
]);
