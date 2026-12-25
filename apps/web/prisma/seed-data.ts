import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { PrismaClient } from "../generated/prisma/client.ts";
import { dish, restaurant } from "../lib/contracts/catalog.ts";

const DATASET = new URL("../../../data/twiggy_genie_v1/", import.meta.url);

// A dataset record is the API shape without computed fields, plus the hidden ones.
const restaurantRecord = restaurant
  .omit({ open_now: true, eta_minutes: true })
  .extend({ description: z.string(), lat: z.number(), lng: z.number() });
const dishRecord = dish.omit({ eta_minutes: true });

function readDataset() {
  const read = (file: string) => JSON.parse(readFileSync(new URL(file, DATASET), "utf8"));
  const restaurants = z.array(restaurantRecord).parse(read("restaurants.json"));
  const dishes = z.array(dishRecord).parse(read("dishes.json"));

  const restaurantIds = new Set(restaurants.map((record) => record.id));
  if (restaurantIds.size !== restaurants.length) throw new Error("Duplicate restaurant id");
  if (new Set(dishes.map((record) => record.id)).size !== dishes.length) {
    throw new Error("Duplicate dish id");
  }
  const orphan = dishes.find((record) => !restaurantIds.has(record.restaurant_id));
  if (orphan) throw new Error(`Dish ${orphan.id} has no restaurant`);

  return { restaurants, dishes };
}

/** Throws unless the table holds exactly the source records. */
function verify(table: string, source: { id: string }[], stored: { id: string }[]) {
  if (stored.length !== source.length) {
    throw new Error(`${table}: ${stored.length} rows, expected ${source.length}`);
  }
  const byId = new Map(stored.map((row) => [row.id, row]));
  for (const record of source) {
    if (!isDeepStrictEqual({ ...byId.get(record.id) }, record)) {
      throw new Error(`${table}: ${record.id} differs from the dataset`);
    }
  }
}

/**
 * Loads the dataset. Safe to run again: existing rows are left alone, then checked.
 * A failed check rolls back, so a run never leaves a half-seeded catalogue.
 */
export async function seed(db: PrismaClient) {
  const { restaurants, dishes } = readDataset();

  await db.$transaction(
    async (tx) => {
      await tx.restaurant.createMany({ data: restaurants, skipDuplicates: true });
      await tx.dish.createMany({ data: dishes, skipDuplicates: true });

      verify("restaurants", restaurants, await tx.restaurant.findMany());
      verify("dishes", dishes, await tx.dish.findMany());
    },
    // The defaults (2s to start, 5s to finish) are too short for a remote
    // database, especially one that has to wake up first.
    { maxWait: 30_000, timeout: 60_000 },
  );

  const perRestaurant = await db.dish.groupBy({ by: ["restaurant_id"], _count: true });
  const counts = perRestaurant.map((group) => group._count);
  return {
    restaurants: restaurants.length,
    closed: restaurants.filter((record) => !record.is_open).length,
    dishes: dishes.length,
    dishesPerRestaurant: { min: Math.min(...counts), max: Math.max(...counts) },
  };
}
