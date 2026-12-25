// Reading, checking and changing a profile.
import type { z } from "zod";
import type { Prisma, Profile } from "@/generated/prisma/client";
import { apiError } from "@/lib/api";
import { voidApprovals } from "@/lib/approvals";
import type { profilePatchBody } from "@/lib/contracts/auth";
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

    await voidApprovals(tx, userId);
    return profile;
  });
}

export function findProfile(userId: string): Promise<Profile> {
  return getDb().profile.findUniqueOrThrow({ where: { user_id: userId } });
}

/**
 * Raising the version by nothing locks the profile row until the transaction
 * ends. Cart, profile and order changes of one user all take this lock, so they
 * happen one at a time.
 */
export function lockProfile(tx: Prisma.TransactionClient, userId: string): Promise<Profile> {
  return tx.profile.update({ where: { user_id: userId }, data: { version: { increment: 0 } } });
}
