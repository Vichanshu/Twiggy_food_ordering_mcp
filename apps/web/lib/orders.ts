// Preview, consent, approval, placement, tracking and cancellation. Every change
// runs in one transaction under the same lock as cart and profile changes, so
// what is checked is what is ordered.
import type { z } from "zod";
import type { OrderChannel, Prisma, Profile } from "@/generated/prisma/client";
import { apiError } from "@/lib/api";
import { voidApprovals } from "@/lib/approvals";
import type { Identity } from "@/lib/auth/tokens";
import {
  type Cart,
  CART_CONTENTS,
  cartProblem,
  clearCart,
  eaterFor,
  restrictionsAfter,
  restrictionsChanged,
} from "@/lib/cart";
import type { ErrorCode } from "@/lib/contracts/common";
import type {
  approveBody,
  consentBody,
  orderPageQuery,
  previewBody,
} from "@/lib/contracts/orders";
import { getDb } from "@/lib/db";
import { chatExceptions, forChat, lockProfile } from "@/lib/profile";
import {
  CONSENT_THRESHOLD,
  dishProblem,
  needsConsent,
  overProfileBudget,
} from "@/lib/rules/dish-rules";
import { deliveryPoint, etaMinutes, travelMinutes } from "@/lib/rules/eta";
import { canCancel, orderTimeline } from "@/lib/rules/order-status";

const CONFIRMATION_MINUTES = 5;
export const CONSENT_MINUTES = 10;

type Tx = Prisma.TransactionClient;
type Problem = { code: ErrorCode; message: string };

const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const unexpired = () => ({ gt: new Date() });

export const sum = (cart: Cart) =>
  cart.items.reduce((total, item) => total + item.quantity * item.dish.price, 0);

const linesOf = (cart: Cart) =>
  cart.items.map(({ dish, quantity }) => ({
    dish_id: dish.id,
    name: dish.name,
    veg_type: dish.veg_type,
    allergens: dish.allergens,
    unit_price: dish.price,
    quantity,
    line_total: quantity * dish.price,
  }));

export const ORDER_CONTENTS = {
  restaurant: { select: { id: true, name: true } },
  items: { orderBy: { dish_id: "asc" } },
} satisfies Prisma.OrderInclude;

type StoredOrder = Prisma.OrderGetPayload<{ include: typeof ORDER_CONTENTS }>;

/** An order as every endpoint returns it, with its status at `now`. */
export function orderView(order: StoredOrder, now: Date) {
  const timeline = orderTimeline(order.placed_at, order.cancelled_at, now);
  return {
    id: order.id,
    status: timeline.at(-1)!.status,
    restaurant: order.restaurant,
    items: order.items.map((item) => ({
      dish_id: item.dish_id,
      name: item.name,
      veg_type: item.veg_type,
      allergens: item.allergens,
      unit_price: item.unit_price,
      quantity: item.quantity,
      line_total: item.quantity * item.unit_price,
    })),
    total: order.total,
    eta_minutes: order.eta_minutes,
    placed_at: order.placed_at.toISOString(),
    timeline: timeline.map(({ status, at }) => ({ status, at: at.toISOString() })),
  };
}

export function findCart(tx: Tx, userId: string): Promise<Cart | null> {
  return tx.cart.findUnique({ where: { user_id: userId }, include: CART_CONTENTS });
}

/**
 * Checks everything about ordering this cart now. Returns the delivery details,
 * or the first rule broken.
 */
async function checkOrder(
  tx: Tx,
  profile: Profile,
  cart: Cart,
  restrictions: ReturnType<typeof restrictionsAfter>,
) {
  const { restaurant } = cart;
  if (!restaurant || cart.items.length === 0) {
    return { problem: { code: "cart_empty", message: "The cart is empty" } as Problem };
  }
  const inCity = await tx.restaurant.findMany({
    where: { city: profile.city },
    select: { city: true, lat: true, lng: true },
  });
  const to = deliveryPoint(profile, inCity);
  const travel = travelMinutes(restaurant, to);
  const eater = eaterFor(profile, restrictions);

  for (const { dish } of cart.items) {
    const code = dishProblem(dish, restaurant, eater);
    if (code) return { problem: { code, message: `${dish.name} cannot be ordered: ${code}` } };
  }
  const problem = cartProblem(cart.items, eater, restrictions, travel);
  if (problem) return { problem };

  return {
    problem: null,
    restaurant: { id: restaurant.id, name: restaurant.name },
    total: sum(cart),
    eta_minutes: etaMinutes(
      cart.items.map((item) => item.dish.prep_minutes),
      travel,
    )!,
    to,
  };
}

/** A consent that still covers exactly this cart, profile and total. */
function findConsent(
  tx: Tx,
  identity: Identity,
  state: { cart_version: number; profile_version: number; total: number },
) {
  return tx.highValueConsent.findFirst({
    where: {
      user_id: identity.userId,
      channel: identity.channel as OrderChannel,
      conversation_id: identity.conversationId,
      used_at: null,
      expires_at: unexpired(),
      ...state,
    },
    orderBy: { expires_at: "desc" },
  });
}

export async function previewOrder(identity: Identity, body: z.output<typeof previewBody>) {
  const { userId, conversationId } = identity;
  const channel = identity.channel as OrderChannel;
  if (channel === "genie" && body.acknowledged_total !== undefined) {
    throw apiError("validation_error", "Genie records consent with the internal endpoint");
  }

  const result = await getDb().$transaction(async (tx) => {
    const profile = await forChat(tx, await lockProfile(tx, userId), identity.conversationId);
    await tx.cart.createMany({ data: [{ user_id: userId }], skipDuplicates: true });
    const cart = (await findCart(tx, userId))!;

    // Restrictions sent here are kept, as on additions, even if refused below.
    const restrictions = restrictionsAfter(cart, body);
    let version = cart.version;
    if (restrictionsChanged(cart, restrictions)) {
      await tx.cart.update({
        where: { id: cart.id },
        data: { ...restrictions, version: { increment: 1 } },
      });
      await voidApprovals(tx, userId);
      version += 1;
    }

    const checked = await checkOrder(tx, profile, cart, restrictions);
    if (checked.problem) return { problem: checked.problem };
    const { restaurant, total, eta_minutes, to } = checked;

    const state = { cart_version: version, profile_version: profile.version, total };
    if (body.acknowledged_total !== undefined) {
      if (body.cart_version !== version) {
        return { problem: { code: "cart_changed", message: "The cart changed" } as Problem };
      }
      if (body.acknowledged_total !== total) {
        const message = `The total is ${total} rupees`;
        return { problem: { code: "total_changed", message } as Problem };
      }
    }

    let consentExpiry: Date | null = null;
    if (needsConsent(total)) {
      // An external client's acknowledgement is its consent.
      if (body.acknowledged_total !== undefined) {
        await tx.highValueConsent.create({
          data: { user_id: userId, channel, ...state, expires_at: minutesFromNow(CONSENT_MINUTES) },
        });
      }
      const consent = await findConsent(tx, identity, state);
      if (!consent) {
        return {
          response: {
            status: "consent_required" as const,
            cart_version: version,
            total,
            threshold: CONSENT_THRESHOLD,
          },
        };
      }
      consentExpiry = consent.expires_at;
    }

    // Only the latest preview can be placed.
    await tx.orderConfirmation.updateMany({
      where: { user_id: userId, used_at: null },
      data: { expires_at: new Date() },
    });
    await tx.genieApproval.updateMany({
      where: { user_id: userId, used_at: null },
      data: { expires_at: new Date() },
    });
    await tx.approvalQuestion.updateMany({
      where: { user_id: userId, type: "confirmation", status: "open" },
      data: { status: "closed" },
    });

    const items = linesOf(cart);
    const warnings: string[] = [];
    const { allowed_allergens } = await chatExceptions(tx, userId, conversationId);
    for (const { name, allergens } of items) {
      const risky = allergens.filter((a) => allowed_allergens.includes(a));
      if (risky.length > 0) {
        warnings.push(`${name} contains ${risky.join(", ")}, which you allowed for this chat`);
      }
    }
    if (overProfileBudget(total, profile.budget)) {
      warnings.push(`The total is above your usual budget of ${profile.budget} rupees`);
    }
    if (to.source === "city_centre") {
      warnings.push(`No location saved: delivery time is to the centre of ${profile.city}`);
    }

    // Never outlives the consent it depends on.
    let expires = minutesFromNow(CONFIRMATION_MINUTES);
    if (consentExpiry && consentExpiry < expires) expires = consentExpiry;
    const confirmation = await tx.orderConfirmation.create({
      data: {
        user_id: userId,
        channel,
        conversation_id: conversationId,
        ...state,
        // Warnings are kept so that a reloaded chat shows the same ones.
        snapshot: { restaurant, items, eta_minutes, address: profile.address, warnings },
        expires_at: expires,
      },
    });

    return {
      response: {
        status: "ready" as const,
        confirmation_id: confirmation.id,
        expires_at: expires.toISOString(),
        cart_version: version,
        restaurant,
        items,
        total,
        eta_minutes,
        address: profile.address,
        warnings,
      },
    };
  });

  // Thrown only now, so that saved restrictions are not rolled back.
  if (result.problem) throw apiError(result.problem.code, result.problem.message);
  return result.response;
}

/** Claims the conversation's open question, so one answer can be recorded once. */
async function answerQuestion(
  tx: Tx,
  identity: Identity,
  match: Prisma.ApprovalQuestionWhereInput,
): Promise<boolean> {
  const { count } = await tx.approvalQuestion.updateMany({
    where: {
      ...match,
      user_id: identity.userId,
      conversation_id: identity.conversationId!,
      status: "open",
      expires_at: unexpired(),
    },
    data: { status: "accepted", answered_at: new Date() },
  });
  return count === 1;
}

export async function recordConsent(identity: Identity, body: z.output<typeof consentBody>) {
  return getDb().$transaction(async (tx) => {
    const profile = await lockProfile(tx, identity.userId);
    const cart = await findCart(tx, identity.userId);
    if (!cart || cart.version !== body.cart_version) {
      throw apiError("cart_changed", "The cart changed");
    }
    if (sum(cart) !== body.total) throw apiError("total_changed", "The total changed");

    const state = { ...body, profile_version: profile.version };
    if (!(await answerQuestion(tx, identity, { type: "consent", ...state }))) {
      throw apiError("forbidden", "There is no open consent question for this cart");
    }
    const consent = await tx.highValueConsent.create({
      data: {
        user_id: identity.userId,
        channel: "genie",
        conversation_id: identity.conversationId,
        ...state,
        expires_at: minutesFromNow(CONSENT_MINUTES),
      },
    });
    return { consent_id: consent.id, expires_at: consent.expires_at.toISOString() };
  });
}

/** The confirmation, only if this user, channel and conversation made it. */
export async function findOwnConfirmation(tx: Tx, identity: Identity, id: string) {
  const confirmation = await tx.orderConfirmation.findFirst({
    where: {
      id,
      user_id: identity.userId,
      channel: identity.channel as OrderChannel,
      conversation_id: identity.conversationId,
    },
  });
  // A group order's confirmation is placed only from the group, never from a personal cart.
  if (!confirmation || (confirmation.snapshot as { group_id?: string }).group_id) {
    throw apiError("confirmation_invalid", "No such confirmation");
  }

  // Checked after ownership, so only the owner learns the order id.
  if (confirmation.used_at) {
    const order = await tx.order.findUniqueOrThrow({ where: { confirmation_id: id } });
    throw apiError("confirmation_used", "This order was already placed", { order_id: order.id });
  }
  if (confirmation.expires_at <= new Date()) {
    throw apiError("confirmation_expired", "Preview the order again");
  }
  return confirmation;
}

export async function approveOrder(identity: Identity, body: z.output<typeof approveBody>) {
  const id = body.confirmation_id;
  return getDb().$transaction(async (tx) => {
    await lockProfile(tx, identity.userId);
    const confirmation = await findOwnConfirmation(tx, identity, id);

    if (!(await answerQuestion(tx, identity, { type: "confirmation", confirmation_id: id }))) {
      throw apiError("confirmation_invalid", "There is no open question for this confirmation");
    }
    const approval = await tx.genieApproval.create({
      data: {
        confirmation_id: id,
        user_id: identity.userId,
        conversation_id: identity.conversationId!,
        expires_at: confirmation.expires_at,
      },
    });
    return {
      approval_id: approval.id,
      confirmation_id: id,
      expires_at: approval.expires_at.toISOString(),
    };
  });
}

export async function placeOrder(identity: Identity, confirmationId: string) {
  const { userId } = identity;
  return getDb().$transaction(async (tx) => {
    const profile = await forChat(tx, await lockProfile(tx, userId), identity.conversationId);
    const confirmation = await findOwnConfirmation(tx, identity, confirmationId);

    const unused = { used_at: null, expires_at: unexpired() };
    if (identity.channel === "genie") {
      const { count } = await tx.genieApproval.updateMany({
        where: { confirmation_id: confirmationId, user_id: userId, ...unused },
        data: { used_at: new Date() },
      });
      if (count === 0) throw apiError("approval_required", "The user has not confirmed this order");
    }

    const cart = await findCart(tx, userId);
    const changed = () => apiError("cart_changed", "The cart or profile changed. Preview again.");
    if (
      !cart ||
      cart.version !== confirmation.cart_version ||
      profile.version !== confirmation.profile_version
    ) {
      throw changed();
    }

    // Every rule again, on today's data, including the delivery limit.
    const checked = await checkOrder(tx, profile, cart, restrictionsAfter(cart, {}));
    if (checked.problem) throw apiError(checked.problem.code, checked.problem.message);

    // Prices must be the ones the user saw.
    const seen = (confirmation.snapshot as { items: ReturnType<typeof linesOf> }).items;
    const key = (lines: typeof seen) =>
      lines.map((line) => `${line.dish_id}:${line.quantity}:${line.unit_price}`).join();
    const items = linesOf(cart);
    if (key(items) !== key(seen) || checked.total !== confirmation.total) throw changed();

    if (needsConsent(checked.total)) {
      const consent = await findConsent(tx, identity, {
        cart_version: cart.version,
        profile_version: profile.version,
        total: checked.total,
      });
      if (!consent) throw apiError("confirmation_expired", "Preview the order again");
      await tx.highValueConsent.update({
        where: { id: consent.id },
        data: { used_at: new Date() },
      });
    }

    await tx.orderConfirmation.update({
      where: { id: confirmationId },
      data: { used_at: new Date() },
    });
    const order = await tx.order.create({
      data: {
        user_id: userId,
        restaurant_id: checked.restaurant.id,
        confirmation_id: confirmationId,
        // The web server's clock, which also reads the status later.
        placed_at: new Date(),
        total: checked.total,
        eta_minutes: checked.eta_minutes,
        delivery_address: profile.address,
        delivery_city: profile.city,
        delivery_lat: checked.to.lat,
        delivery_lng: checked.to.lng,
        location_source: checked.to.source,
        items: {
          create: cart.items.map(({ dish, quantity }) => ({
            dish_id: dish.id,
            name: dish.name,
            veg_type: dish.veg_type,
            allergens: dish.allergens,
            unit_price: dish.price,
            quantity,
          })),
        },
      },
      include: ORDER_CONTENTS,
    });

    // The next order starts with an empty, unrestricted cart.
    await clearCart(tx, cart.id);
    await voidApprovals(tx, userId);

    return orderView(order, order.placed_at);
  });
}

export async function listOrders(userId: string, query: z.output<typeof orderPageQuery>) {
  const { page, limit, personal_only } = query;
  const db = getDb();
  // Genie learns habits from history, and a group order holds other people's choices.
  const group = personal_only
    ? await db.orderConfirmation.findMany({
        where: { user_id: userId, snapshot: { path: ["group_id"], string_starts_with: "" } },
        select: { id: true },
      })
    : [];
  const where = { user_id: userId, confirmation_id: { notIn: group.map(({ id }) => id) } };
  const [total, orders] = await Promise.all([
    db.order.count({ where }),
    db.order.findMany({
      where,
      include: ORDER_CONTENTS,
      // The id settles orders placed at the same instant, so pages never overlap.
      orderBy: [{ placed_at: "desc" }, { id: "desc" }],
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  const now = new Date();
  return {
    orders: orders.map((order) => orderView(order, now)),
    total,
    page,
    limit,
    has_more: page * limit < total,
  };
}

/** The order, only if it is this user's. Anyone else's looks like it is not there. */
async function findOwnOrder(db: Tx, userId: string, id: string): Promise<StoredOrder> {
  const order = await db.order.findFirst({
    where: { id, user_id: userId },
    include: ORDER_CONTENTS,
  });
  if (!order) throw apiError("not_found", "No such order");
  return order;
}

export async function trackOrder(userId: string, id: string) {
  return orderView(await findOwnOrder(getDb(), userId, id), new Date());
}

export async function cancelOrder(userId: string, id: string) {
  return getDb().$transaction(async (tx) => {
    // Two cancellations take turns, so the second one sees the first.
    await lockProfile(tx, userId);
    const order = await findOwnOrder(tx, userId, id);
    const now = new Date();
    const { status } = orderView(order, now);
    if (!canCancel(status)) {
      throw apiError("cancel_not_allowed", `An order that is ${status} cannot be cancelled`);
    }
    await tx.order.update({ where: { id }, data: { cancelled_at: now } });
    return orderView({ ...order, cancelled_at: now }, now);
  });
}
