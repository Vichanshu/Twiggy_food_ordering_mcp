import { z } from "zod";
import * as auth from "./auth";
import * as catalog from "./catalog";
import * as chat from "./chat";
import { type ErrorCode, pageQuery } from "./common";
import * as orders from "./orders";

export type Endpoint = {
  method: "get" | "post" | "patch";
  path: string;
  summary: string;
  // none: public. session: browser cookie. user: cookie or bearer token.
  // token: bearer token only, because a confirmation is bound to its channel.
  // internal: genie bearer token plus the service key.
  auth: "none" | "session" | "user" | "token" | "internal";
  status: 200 | 201;
  query?: z.ZodType;
  body?: z.ZodType;
  response: z.ZodType;
  // "sse" means each event of the stream matches the response schema.
  format?: "sse";
  // Name of the example response in contracts/mocks.
  mock: string;
  errors: ErrorCode[];
};

const okResponse = z.strictObject({ status: z.literal("ok") });
const orderPageQuery = z.strictObject(pageQuery);
const INPUT: ErrorCode = "validation_error";
const AUTH: ErrorCode = "unauthorized";

export const endpoints: Endpoint[] = [
  {
    method: "get",
    path: "/api/health",
    summary: "Check that the web app is running",
    auth: "none",
    status: 200,
    response: okResponse,
    mock: "health",
    errors: [],
  },

  {
    method: "post",
    path: "/api/auth/signup",
    summary: "Create an account and sign in",
    auth: "none",
    status: 201,
    body: auth.signupBody,
    response: auth.userResponse,
    mock: "user",
    errors: [INPUT, "forbidden", "email_taken", "rate_limited"],
  },
  {
    method: "post",
    path: "/api/auth/login",
    summary: "Sign in",
    auth: "none",
    status: 200,
    body: auth.loginBody,
    response: auth.userResponse,
    mock: "user",
    errors: [INPUT, AUTH, "forbidden", "rate_limited"],
  },
  {
    method: "post",
    path: "/api/auth/logout",
    summary: "Sign out",
    auth: "session",
    status: 200,
    response: okResponse,
    mock: "health",
    errors: [AUTH, "forbidden"],
  },
  {
    method: "get",
    path: "/api/auth/me",
    summary: "Get the current user and token channel",
    auth: "user",
    status: 200,
    response: auth.meResponse,
    mock: "me",
    errors: [AUTH],
  },
  {
    method: "post",
    path: "/api/auth/tokens",
    summary: "Create a token for an MCP client",
    auth: "session",
    status: 201,
    response: auth.tokenResponse,
    mock: "token",
    errors: [AUTH, "forbidden", "rate_limited"],
  },
  {
    method: "post",
    path: "/api/auth/tokens/revoke",
    summary: "Revoke all of your MCP tokens",
    auth: "session",
    status: 200,
    response: okResponse,
    mock: "health",
    errors: [AUTH, "forbidden"],
  },
  {
    method: "get",
    path: "/api/profile",
    summary: "Get the profile",
    auth: "user",
    status: 200,
    response: auth.profileResponse,
    mock: "profile",
    errors: [AUTH],
  },
  {
    method: "patch",
    path: "/api/profile",
    summary: "Change the profile",
    auth: "session",
    status: 200,
    body: auth.profilePatchBody,
    response: auth.profileResponse,
    mock: "profile",
    errors: [INPUT, AUTH, "forbidden"],
  },
  {
    method: "post",
    path: "/api/eval/token",
    summary: "Create a test user and return a token",
    auth: "none",
    status: 200,
    body: auth.evalTokenBody,
    response: auth.tokenResponse,
    mock: "token",
    errors: [INPUT, "rate_limited"],
  },

  {
    method: "get",
    path: "/api/restaurants",
    summary: "Search restaurants and dishes",
    auth: "user",
    status: 200,
    query: catalog.searchQuery,
    response: catalog.searchResponse,
    mock: "search",
    errors: [INPUT, AUTH],
  },
  {
    method: "get",
    path: "/api/restaurants/{id}/menu",
    summary: "Get the safe dishes of a restaurant",
    auth: "user",
    status: 200,
    query: catalog.menuQuery,
    response: catalog.menuResponse,
    mock: "menu",
    errors: [INPUT, AUTH, "not_found"],
  },
  {
    method: "get",
    path: "/api/dishes/{id}",
    summary: "Get one dish",
    auth: "user",
    status: 200,
    response: catalog.dishResponse,
    mock: "dish",
    errors: [AUTH, "not_found"],
  },

  {
    method: "get",
    path: "/api/cart",
    summary: "View the cart",
    auth: "user",
    status: 200,
    response: orders.cartResponse,
    mock: "cart",
    errors: [AUTH],
  },
  {
    method: "post",
    path: "/api/cart/items",
    summary: "Add, change or remove a cart item",
    auth: "user",
    status: 200,
    body: orders.cartItemBody,
    response: orders.cartResponse,
    mock: "cart",
    errors: [INPUT, AUTH, "forbidden", "not_found", "diet_conflict", "allergen_conflict", "restaurant_closed", "different_city",
      "different_restaurant", "budget_exceeded"],
  },

  {
    method: "post",
    path: "/api/orders/preview",
    summary: "Preview the order and get a confirmation id",
    auth: "token",
    status: 200,
    body: orders.previewBody,
    response: orders.previewResponse,
    mock: "preview-ready",
    errors: [INPUT, AUTH, "cart_empty", "cart_changed", "total_changed", "diet_conflict", "allergen_conflict", "restaurant_closed",
      "different_city", "budget_exceeded"],
  },
  {
    method: "post",
    path: "/api/orders",
    summary: "Place a previewed order",
    auth: "token",
    status: 201,
    body: orders.placeOrderBody,
    response: orders.orderResponse,
    mock: "order",
    errors: [INPUT, AUTH, "approval_required", "confirmation_invalid", "confirmation_expired", "confirmation_used", "cart_changed", "diet_conflict", "allergen_conflict", "restaurant_closed",
      "different_city", "budget_exceeded"],
  },
  {
    method: "get",
    path: "/api/orders",
    summary: "List past orders",
    auth: "user",
    status: 200,
    query: orderPageQuery,
    response: orders.orderListResponse,
    mock: "order-list",
    errors: [INPUT, AUTH],
  },
  {
    method: "get",
    path: "/api/orders/{id}",
    summary: "Track an order",
    auth: "user",
    status: 200,
    response: orders.orderResponse,
    mock: "order",
    errors: [AUTH, "not_found"],
  },
  {
    method: "get",
    path: "/api/orders/{id}/events",
    summary: "Stream order status changes",
    auth: "session",
    status: 200,
    response: orders.orderResponse,
    format: "sse",
    mock: "order",
    errors: [AUTH, "not_found"],
  },
  {
    method: "post",
    path: "/api/orders/{id}/cancel",
    summary: "Cancel an order",
    auth: "user",
    status: 200,
    response: orders.orderResponse,
    mock: "order-cancelled",
    errors: [AUTH, "not_found", "cancel_not_allowed"],
  },

  {
    method: "post",
    path: "/api/internal/orders/consent",
    summary: "Record consent for a total above 2,000 rupees",
    auth: "internal",
    status: 201,
    body: orders.consentBody,
    response: orders.consentResponse,
    mock: "consent",
    errors: [INPUT, AUTH, "forbidden", "cart_changed", "total_changed"],
  },
  {
    method: "post",
    path: "/api/internal/orders/approve",
    summary: "Record that the user confirmed a preview",
    auth: "internal",
    status: 201,
    body: orders.approveBody,
    response: orders.approveResponse,
    mock: "approval",
    errors: [INPUT, AUTH, "forbidden", "confirmation_invalid", "confirmation_expired", "confirmation_used"],
  },

  {
    method: "post",
    path: "/api/conversations",
    summary: "Start a conversation",
    auth: "session",
    status: 201,
    response: chat.conversationResponse,
    mock: "conversation",
    errors: [AUTH],
  },
  {
    method: "get",
    path: "/api/conversations",
    summary: "List conversations",
    auth: "session",
    status: 200,
    response: chat.conversationListResponse,
    mock: "conversation-list",
    errors: [AUTH],
  },
  {
    method: "get",
    path: "/api/conversations/{id}",
    summary: "Get a conversation and its open question",
    auth: "session",
    status: 200,
    response: chat.conversationDetailResponse,
    mock: "conversation-detail",
    errors: [AUTH, "not_found"],
  },
  {
    method: "post",
    path: "/api/chat",
    summary: "Send a message or button press and stream the reply",
    auth: "session",
    status: 200,
    body: chat.chatBody,
    response: chat.chatEvent,
    format: "sse",
    mock: "chat-events",
    errors: [INPUT, AUTH, "not_found",
      "question_invalid",
      "question_expired",
      "question_closed",
      "cart_changed",
      "total_changed", "rate_limited"],
  },
];
