// The cart. Each change runs in one transaction that first locks the user's
// profile row, so changes to the cart and profile happen one at a time.
import type { z } from "zod";
import type { Allergen, Diet, Prisma, Profile } from "@/generated/prisma/client";
import { apiError } from "@/lib/api";
import { voidApprovals } from "@/lib/approvals";
import type { ErrorCode } from "@/lib/contracts/common";
import { type cartItemBody, maxItemQuantity } from "@/lib/contracts/orders";
import { getDb } from "@/lib/db";
import { checkBudget, forChat, lockProfile, requireValue } from "@/lib/profile";
import { dishProblem, type Eater, safetyProblem, withinLimit } from "@/lib/rules/dish-rules";
import { deliveryPoint, etaMinutes, travelMinutes } from "@/lib/rules/eta";
import { type City, normaliseAllergens, normaliseDiet } from "@/lib/rules/normalise";

type Change = z.output<typeof cartItemBody>;
type Problem = { code: ErrorCode; message: string };

// Restaurant descriptions are never selected: they may carry instructions.
export const CART_CONTENTS = {
  restaurant: {
    select: {
      id: true,
      name: true,
      city: true,
      lat: true,
      lng: true,
      is_open: true,
      open_hours: true,
    },
  },
  items: { include: { dish: true }, orderBy: { dish_id: "asc" } },
} satisfies Prisma.CartInclude;

export type Cart = Prisma.CartGetPayload<{ include: typeof CART_CONTENTS }>;
type Line = { quantity: number; dish: Cart["items"][number]["dish"] };

// Strictest first: each allows only dishes that the next one also allows.
const STRICTNESS: Diet[] = ["jain", "veg", "eggetarian", "nonveg"];

function stricter(current: Diet | null, stated?: Diet): Diet | null {
  if (!stated) return current;
  if (!current) return stated;
  return STRICTNESS.indexOf(stated) < STRICTNESS.indexOf(current) ? stated : current;
}

/** The cart as it is when a new order starts. The profile is not part of it. */
function emptied(cart: Cart): Cart {
  return {
    ...cart,
    restaurant_id: null,
    restaurant: null,
    items: [],
    diet: null,
    excluded_allergens: [],
    max_total: null,
    max_eta_minutes: null,
  };
}

/**
 * The restrictions once this request is counted. Exclusions add up, the
 * strictest diet stays, and a limit changes only when one is stated.
 */
export function restrictionsAfter(
  cart: Cart,
  change: Partial<Pick<Change, "diet" | "exclude_allergens" | "max_total" | "max_eta_minutes">>,
) {
  const stated = change.diet === undefined ? undefined : requireValue(normaliseDiet(change.diet));
  const excluded = requireValue(normaliseAllergens(change.exclude_allergens ?? []));
  if (change.max_total !== undefined) checkBudget(change.max_total);
  return {
    diet: stricter(cart.diet, stated),
    excluded_allergens: [...new Set<Allergen>([...cart.excluded_allergens, ...excluded])],
    max_total: change.max_total ?? cart.max_total,
    max_eta_minutes: change.max_eta_minutes ?? cart.max_eta_minutes,
  };
}

/** Whether the request added to what the cart already restricts. */
export function restrictionsChanged(
  cart: Cart,
  restrictions: ReturnType<typeof restrictionsAfter>,
): boolean {
  return (
    restrictions.diet !== cart.diet ||
    restrictions.max_total !== cart.max_total ||
    restrictions.max_eta_minutes !== cart.max_eta_minutes ||
    restrictions.excluded_allergens.length !== cart.excluded_allergens.length
  );
}

export function eaterFor(profile: Profile, restrictions: ReturnType<typeof restrictionsAfter>): Eater {
  return {
    city: profile.city as City,
    diet: profile.diet,
    allergens: profile.allergens,
    orderDiet: restrictions.diet ?? undefined,
    excludedAllergens: restrictions.excluded_allergens,
  };
}

/** Minutes from a restaurant to where the user is. */
async function travelFor(
  db: Prisma.TransactionClient,
  profile: Profile,
  restaurant: { lat: number; lng: number },
): Promise<number> {
  const inCity = await db.restaurant.findMany({
    where: { city: profile.city },
    select: { city: true, lat: true, lng: true },
  });
  return travelMinutes(restaurant, deliveryPoint(profile, inCity));
}

/**
 * The first rule these cart lines break, or null. It checks the whole cart, so
 * a dish that has become unsafe since it was added is caught too.
 */
export function cartProblem(
  lines: Line[],
  eater: Eater,
  limits: { max_total: number | null; max_eta_minutes: number | null },
  travel: number,
): Problem | null {
  for (const { dish } of lines) {
    const conflict = safetyProblem(dish, eater);
    if (conflict) return { code: conflict, message: `Remove ${dish.name} first: ${conflict}` };
  }

  const total = lines.reduce((sum, line) => sum + line.quantity * line.dish.price, 0);
  if (!withinLimit(total, limits.max_total)) {
    return {
      code: "budget_exceeded",
      message: `The total would be ${total} rupees, above the order budget of ${limits.max_total}`,
    };
  }

  const prepTimes = lines.map((line) => line.dish.prep_minutes);
  const eta = etaMinutes(prepTimes, travel);
  if (eta !== null && !withinLimit(eta, limits.max_eta_minutes)) {
    return {
      code: "validation_error",
      message: `Delivery would take ${eta} minutes, above the limit of ${limits.max_eta_minutes}`,
    };
  }
  return null;
}

/** Why the dish cannot go up to this quantity, or null if it can. */
async function refusal(
  tx: Prisma.TransactionClient,
  cart: Cart,
  profile: Profile,
  restrictions: ReturnType<typeof restrictionsAfter>,
  dishId: string,
  quantity: number,
): Promise<Problem | null> {
  if (quantity > maxItemQuantity()) {
    return { code: "validation_error", message: `At most ${maxItemQuantity()} of one dish` };
  }
  const dish = await tx.dish.findUnique({
    where: { id: dishId },
    include: {
      restaurant: { select: { city: true, is_open: true, open_hours: true, lat: true, lng: true } },
    },
  });
  if (!dish) return { code: "not_found", message: "No such dish" };

  if (cart.items.length > 0 && cart.restaurant_id !== dish.restaurant_id) {
    return {
      code: "different_restaurant",
      message: `The cart holds dishes from ${cart.restaurant!.name}. Remove them first.`,
    };
  }
  const eater = eaterFor(profile, restrictions);
  const problem = dishProblem(dish, dish.restaurant, eater);
  if (problem) return { code: problem, message: `${dish.name} cannot be ordered: ${problem}` };

  const others = cart.items.filter((item) => item.dish_id !== dishId);
  const travel = await travelFor(tx, profile, dish.restaurant);
  return cartProblem([...others, { quantity, dish }], eater, restrictions, travel);
}

/**
 * Adds, sets or removes one dish. Restrictions stated in the request are kept
 * even when the dish is refused, so that an allergy is never dropped. A refused
 * reset is different: it keeps the old cart and saves only new allergen
 * exclusions.
 */
export async function changeCart(userId: string, change: Change, conversationId?: string | null) {
  const problem = await getDb().$transaction(async (tx) => {
    const profile = await forChat(tx, await lockProfile(tx, userId), conversationId);
    await tx.cart.createMany({ data: [{ user_id: userId }], skipDuplicates: true });
    const saved = await tx.cart.findUniqueOrThrow({
      where: { user_id: userId },
      include: CART_CONTENTS,
    });
    const cart = change.reset ? emptied(saved) : saved;

    const restrictions = restrictionsAfter(cart, change);
    const restricted = restrictionsChanged(cart, restrictions);

    const held = cart.items.find((item) => item.dish_id === change.dish_id);
    const before = held?.quantity ?? 0;
    const after = change.mode === "add" ? before + change.quantity : change.quantity;

    // Removing and reducing are always allowed.
    const refused =
      after > before
        ? await refusal(tx, cart, profile, restrictions, change.dish_id, after)
        : null;
    // Nothing has been written yet, so the old cart and its limits are still there.
    if (refused && change.reset) {
      const kept = [...new Set([...saved.excluded_allergens, ...restrictions.excluded_allergens])];
      if (kept.length === saved.excluded_allergens.length) {
        return { ...refused, message: `${refused.message}. The cart was not changed.` };
      }
      await tx.cart.update({
        where: { id: saved.id },
        data: { excluded_allergens: kept, version: { increment: 1 } },
      });
      await voidApprovals(tx, userId);
      const note = "The cart was not reset, but the new allergen exclusions are saved.";
      return { ...refused, message: `${refused.message}. ${note}` };
    }
    const moved = !refused && after !== before;
    if (!restricted && !moved && !change.reset) return refused;
    if (change.reset) await tx.cartItem.deleteMany({ where: { cart_id: cart.id } });

    let restaurantId = cart.restaurant_id;
    if (moved) {
      const key = { cart_id_dish_id: { cart_id: cart.id, dish_id: change.dish_id } };
      if (after === 0) {
        await tx.cartItem.delete({ where: key });
        // An empty cart is free to take another restaurant. Restrictions stay.
        if (cart.items.length === 1) restaurantId = null;
      } else if (held) {
        await tx.cartItem.update({ where: key, data: { quantity: after } });
      } else {
        const dish = await tx.dish.findUniqueOrThrow({ where: { id: change.dish_id } });
        restaurantId = dish.restaurant_id;
        // The cart names the restaurant before its item can.
        await tx.cart.update({ where: { id: cart.id }, data: { restaurant_id: restaurantId } });
        await tx.cartItem.create({
          data: { cart_id: cart.id, dish_id: dish.id, restaurant_id: restaurantId, quantity: after },
        });
      }
    }
    await tx.cart.update({
      where: { id: cart.id },
      data: { ...restrictions, restaurant_id: restaurantId, version: { increment: 1 } },
    });
    await voidApprovals(tx, userId);

    if (refused && restricted) {
      return { ...refused, message: `${refused.message}. Your order restrictions are saved.` };
    }
    return refused;
  });

  // Thrown only now, so that a saved restriction is not rolled back.
  if (problem) throw apiError(problem.code, problem.message);
  return viewCart(userId);
}

/** An empty, unrestricted cart, ready for the next order. */
export async function clearCart(tx: Prisma.TransactionClient, cartId: string) {
  await tx.cartItem.deleteMany({ where: { cart_id: cartId } });
  await tx.cart.update({
    where: { id: cartId },
    data: {
      restaurant_id: null,
      diet: null,
      excluded_allergens: [],
      max_total: null,
      max_eta_minutes: null,
      version: { increment: 1 },
    },
  });
}

export async function viewCart(userId: string) {
  const db = getDb();
  const cart = await db.cart.findUnique({ where: { user_id: userId }, include: CART_CONTENTS });
  const items = (cart?.items ?? []).map(({ dish, quantity }) => ({
    dish_id: dish.id,
    name: dish.name,
    veg_type: dish.veg_type,
    allergens: dish.allergens,
    unit_price: dish.price,
    quantity,
    line_total: quantity * dish.price,
  }));

  let eta: number | null = null;
  if (cart?.restaurant && items.length > 0) {
    const profile = await db.profile.findUniqueOrThrow({ where: { user_id: userId } });
    const travel = await travelFor(db, profile, cart.restaurant);
    eta = etaMinutes(
      cart.items.map((item) => item.dish.prep_minutes),
      travel,
    );
  }

  return {
    version: cart?.version ?? 0,
    restaurant: cart?.restaurant ? { id: cart.restaurant.id, name: cart.restaurant.name } : null,
    items,
    total: items.reduce((sum, item) => sum + item.line_total, 0),
    eta_minutes: eta,
    max_total: cart?.max_total ?? null,
    max_eta_minutes: cart?.max_eta_minutes ?? null,
    diet: cart?.diet ?? null,
    excluded_allergens: cart?.excluded_allergens ?? [],
  };
}
