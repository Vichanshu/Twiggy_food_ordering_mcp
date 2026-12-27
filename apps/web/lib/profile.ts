// Reading, checking and changing a profile.
import type { z } from "zod";
import type { Allergen, Prisma, Profile } from "@/generated/prisma/client";
import { apiError } from "@/lib/api";
import { voidApprovals } from "@/lib/approvals";
import type { profilePatchBody } from "@/lib/contracts/auth";
import type { Identity } from "@/lib/auth/tokens";
import { getDb } from "@/lib/db";
import { deliveryPoint, distanceKm } from "@/lib/rules/eta";
import {
  type Normalised,
  normaliseAllergens,
  normaliseCity,
  normaliseDiet,
} from "@/lib/rules/normalise";

const MAX_KM_FROM_CITY = 50;
// The largest number the budget column holds.
const MAX_BUDGET = 2_147_483_647;

export function profileView(profile: Profile) {
  const { address, lat, lng, city, diet, allergens, budget, version } = profile;
  return { address, lat, lng, city, diet, allergens, budget, version };
}

/** The normalised value, or the request is refused. */
export function requireValue<T>(result: Normalised<T>): T {
  if (!result.ok) throw apiError(result.error.code, result.error.message);
  return result.value;
}

export function checkBudget(budget: number) {
  if (budget > MAX_BUDGET) throw apiError("validation_error", "budget: too large");
}

/**
 * Applies a change, and in the same transaction voids everything that was
 * approved for the old profile.
 */
export async function updateProfile(userId: string, patch: z.output<typeof profilePatchBody>) {
  const { address, lat, lng, budget } = patch;
  if ((lat === undefined) !== (lng === undefined)) {
    throw apiError("validation_error", "Send lat and lng together");
  }
  if (budget !== undefined) checkBudget(budget);
  const city = patch.city === undefined ? undefined : requireValue(normaliseCity(patch.city));
  const diet = patch.diet === undefined ? undefined : requireValue(normaliseDiet(patch.diet));
  const allergens =
    patch.allergens === undefined ? undefined : requireValue(normaliseAllergens(patch.allergens));

  return getDb().$transaction(async (tx) => {
    // Raising the version first locks the row, so two changes cannot interleave.
    // Anything refused below rolls this back.
    const current = await tx.profile.update({
      where: { user_id: userId },
      data: { version: { increment: 1 } },
    });
    const newCity = city ?? current.city;
    // Coordinates and address of the old city would give wrong delivery times.
    const moved = newCity !== current.city;

    if (lat !== undefined && lng !== undefined) {
      const restaurants = await tx.restaurant.findMany({
        where: { city: newCity },
        select: { city: true, lat: true, lng: true },
      });
      const centre = deliveryPoint({ city: newCity }, restaurants);
      if (distanceKm(centre, { lat, lng }) > MAX_KM_FROM_CITY) {
        throw apiError(
          "validation_error",
          `lat and lng must be within ${MAX_KM_FROM_CITY} km of ${newCity}`,
        );
      }
    }

    const profile = await tx.profile.update({
      where: { user_id: userId },
      data: {
        city,
        diet,
        allergens,
        budget,
        address: address ?? (moved ? null : undefined),
        lat: lat ?? (moved ? null : undefined),
        lng: lng ?? (moved ? null : undefined),
      },
    });

    // The cart's restaurant is in the old city. What the order excludes stays.
    if (moved) {
      await tx.cartItem.deleteMany({ where: { cart: { user_id: userId } } });
      await tx.cart.updateMany({
        where: { user_id: userId, restaurant_id: { not: null } },
        data: { restaurant_id: null, version: { increment: 1 } },
      });
    }

    await voidApprovals(tx, userId);
    return profile;
  });
}

export function findProfile(userId: string): Promise<Profile> {
  return getDb().profile.findUniqueOrThrow({ where: { user_id: userId } });
}

/** What the user agreed to in this chat. Only Genie tokens belong to a chat. */
export async function chatExceptions(
  db: Prisma.TransactionClient,
  userId: string,
  conversationId: string | null | undefined,
): Promise<{ allow_nonveg: boolean; allowed_allergens: Allergen[] }> {
  const chat = conversationId
    ? await db.conversation.findFirst({
        where: { id: conversationId, user_id: userId },
        select: { allow_nonveg: true, allowed_allergens: true },
      })
    : null;
  return chat ?? { allow_nonveg: false, allowed_allergens: [] };
}

/**
 * The profile as it applies to one request: in this chat, non-veg and the named
 * allergens the user agreed to are no longer refused. MCP and browser callers
 * have no chat, so they always see the saved profile.
 */
export async function forChat(
  db: Prisma.TransactionClient,
  profile: Profile,
  conversationId: string | null | undefined,
): Promise<Profile> {
  if (!conversationId) return profile;
  const chat = await chatExceptions(db, profile.user_id, conversationId);
  return {
    ...profile,
    diet: chat.allow_nonveg ? "nonveg" : profile.diet,
    allergens: profile.allergens.filter((a) => !chat.allowed_allergens.includes(a)),
  };
}

/** Records the user's yes. The caller has already checked who is asking. */
export async function allowNonveg(userId: string, conversationId: string) {
  await getDb().$transaction(async (tx) => {
    await lockProfile(tx, userId);
    await tx.conversation.update({
      where: { id_user_id: { id: conversationId, user_id: userId } },
      data: { allow_nonveg: true },
    });
    // A vegetarian limit saved on the cart would still refuse what was just allowed.
    const { count } = await tx.cart.updateMany({
      where: { user_id: userId, diet: { not: null } },
      data: { diet: null, version: { increment: 1 } },
    });
    if (count > 0) await voidApprovals(tx, userId);
  });
}

/**
 * Records a yes to the named allergens. Returns every allergen now allowed, and
 * which of the limits stated in the chat still apply.
 */
export async function allowAllergens(
  userId: string,
  conversationId: string,
  allergens: Allergen[],
  stated: string[],
) {
  const excluded = requireValue(normaliseAllergens(stated));
  return getDb().$transaction(async (tx) => {
    await lockProfile(tx, userId);
    const chat = await chatExceptions(tx, userId, conversationId);
    const allowed = [...new Set([...chat.allowed_allergens, ...allergens])];
    await tx.conversation.update({
      where: { id_user_id: { id: conversationId, user_id: userId } },
      data: { allowed_allergens: allowed },
    });
    // An exclusion saved on the cart would still refuse what was just allowed.
    const cart = await tx.cart.findUnique({ where: { user_id: userId } });
    const kept = cart?.excluded_allergens.filter((a) => !allergens.includes(a)) ?? [];
    if (cart && kept.length !== cart.excluded_allergens.length) {
      await tx.cart.update({
        where: { id: cart.id },
        data: { excluded_allergens: kept, version: { increment: 1 } },
      });
      await voidApprovals(tx, userId);
    }
    return {
      allowed_allergens: allowed,
      exclude_allergens: excluded.filter((a) => !allergens.includes(a)),
    };
  });
}

export async function chatProfile(identity: Identity): Promise<Profile> {
  return forChat(getDb(), await findProfile(identity.userId), identity.conversationId);
}

/**
 * Raising the version by nothing locks the profile row until the transaction
 * ends. Cart, profile and order changes of one user all take this lock, so they
 * happen one at a time.
 */
export function lockProfile(tx: Prisma.TransactionClient, userId: string): Promise<Profile> {
  return tx.profile.update({ where: { user_id: userId }, data: { version: { increment: 0 } } });
}
