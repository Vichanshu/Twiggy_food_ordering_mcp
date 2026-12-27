// Group orders. A group has its own items, apart from every personal cart, and
// each person's items are checked against that person's own profile. Only the
// owner previews and places. Every change locks the group row, so changes to one
// group happen one at a time.
import { randomBytes } from "node:crypto";
import type { z } from "zod";
import type { Prisma, Profile } from "@/generated/prisma/client";
import { apiError } from "@/lib/api";
import { voidApprovals } from "@/lib/approvals";
import { hashToken } from "@/lib/auth/tokens";
import { CART_CONTENTS, clearCart, restrictionsAfter } from "@/lib/cart";
import type { groupItemBody, groupPreviewBody } from "@/lib/contracts/group";
import { maxItemQuantity } from "@/lib/contracts/orders";
import { getDb } from "@/lib/db";
import { ORDER_CONTENTS, orderView } from "@/lib/orders";
import { lockProfile } from "@/lib/profile";
import {
  CONSENT_THRESHOLD,
  dishProblem,
  needsConsent,
  overProfileBudget,
  safetyProblem,
  withinLimit,
} from "@/lib/rules/dish-rules";
import { deliveryPoint, etaMinutes, travelMinutes } from "@/lib/rules/eta";
import type { City } from "@/lib/rules/normalise";

const GROUP_HOURS = 2;
// The owner and five friends.
const MAX_MEMBERS = 6;
const CONFIRMATION_MINUTES = 5;

const GROUP_CONTENTS = {
  restaurant: CART_CONTENTS.restaurant,
  members: {
    orderBy: [{ joined_at: "asc" }, { user_id: "asc" }],
    include: {
      user: { select: { name: true, profile: true } },
      items: { include: { dish: true }, orderBy: { dish_id: "asc" } },
    },
  },
} satisfies Prisma.GroupOrderInclude;

type Tx = Prisma.TransactionClient;
type Group = Prisma.GroupOrderGetPayload<{ include: typeof GROUP_CONTENTS }>;
type Member = Group["members"][number];
type Dish = Member["items"][number]["dish"];

const noSuchGroup = () => apiError("not_found", "No such group order");
const changed = () =>
  apiError("cart_changed", "The group order or a profile changed. Preview again.");

const isOpen = (group: { closed_at: Date | null; expires_at: Date }) =>
  !group.closed_at && group.expires_at > new Date();

/** What one person may eat here. The city is the owner's: that is where it goes. */
function eaterOf(member: Member, city: string) {
  const { diet, allergens } = member.user.profile!;
  return {
    city: city as City,
    diet,
    allergens,
    orderDiet: member.diet ?? undefined,
    excludedAllergens: member.excluded_allergens,
  };
}

/** Everyone's dishes added up, as they would be ordered. */
function linesOf(group: Group) {
  const lines = new Map<string, { dish: Dish; quantity: number }>();
  for (const member of group.members) {
    for (const { dish, quantity } of member.items) {
      const held = lines.get(dish.id)?.quantity ?? 0;
      lines.set(dish.id, { dish, quantity: held + quantity });
    }
  }
  return [...lines.values()].sort((a, b) => a.dish.id.localeCompare(b.dish.id));
}

const totalOf = (lines: { dish: Dish; quantity: number }[]) =>
  lines.reduce((total, { dish, quantity }) => total + quantity * dish.price, 0);

/** The group, if this user is in it. Anyone else is told there is none. */
async function findGroup(tx: Tx, userId: string, groupId: string): Promise<Group> {
  const group = await tx.groupOrder.findFirst({
    where: { id: groupId, members: { some: { user_id: userId } } },
    include: GROUP_CONTENTS,
  });
  if (!group) throw noSuchGroup();
  return group;
}

async function lockGroup(tx: Tx, userId: string, groupId: string): Promise<Group> {
  await tx.$queryRaw`SELECT id FROM group_orders WHERE id = ${groupId} FOR UPDATE`;
  return findGroup(tx, userId, groupId);
}

function requireOpen(group: Group) {
  if (!isOpen(group)) throw apiError("forbidden", "This group order has ended");
}

function requireOwner(group: Group, userId: string) {
  if (group.owner_id !== userId) throw apiError("forbidden", "Only the owner can do this");
}

function groupView(group: Group, userId: string) {
  return {
    id: group.id,
    status: group.order_id ? "ordered" : isOpen(group) ? "open" : "ended",
    is_owner: group.owner_id === userId,
    restaurant: { id: group.restaurant.id, name: group.restaurant.name },
    expires_at: group.expires_at.toISOString(),
    version: group.version,
    // Names and dishes only: no one sees another person's diet, allergies or address.
    members: group.members.map((member) => ({
      id: member.user_id,
      name: member.user.name ?? "Guest",
      you: member.user_id === userId,
      owner: member.user_id === group.owner_id,
      items: member.items.map(({ dish, quantity }) => ({
        dish_id: dish.id,
        name: dish.name,
        allergens: dish.allergens,
        quantity,
        line_total: quantity * dish.price,
      })),
    })),
    total: totalOf(linesOf(group)),
  };
}

const newInvite = () => randomBytes(32).toString("base64url");

/** Moves the owner's cart into a new group, so the same food cannot be ordered twice. */
export async function createGroup(userId: string) {
  return getDb().$transaction(async (tx) => {
    const profile = await lockProfile(tx, userId);
    const cart = await tx.cart.findUnique({ where: { user_id: userId }, include: CART_CONTENTS });
    if (!cart?.restaurant || cart.items.length === 0) {
      throw apiError("cart_empty", "Add a dish to your cart first");
    }
    const { diet, excluded_allergens, max_total, max_eta_minutes } = restrictionsAfter(cart, {});
    const eater = {
      city: profile.city as City,
      diet: profile.diet,
      allergens: profile.allergens,
      orderDiet: diet ?? undefined,
      excludedAllergens: excluded_allergens,
    };
    for (const { dish } of cart.items) {
      const code = dishProblem(dish, cart.restaurant, eater);
      if (code) throw apiError(code, `${dish.name} cannot be ordered: ${code}`);
    }

    // One open group at a time: a new one ends the last.
    await tx.groupOrder.updateMany({
      where: { owner_id: userId, closed_at: null },
      data: { closed_at: new Date() },
    });
    const token = newInvite();
    const group = await tx.groupOrder.create({
      data: {
        owner_id: userId,
        restaurant_id: cart.restaurant.id,
        token_hash: hashToken(token),
        expires_at: new Date(Date.now() + GROUP_HOURS * 3_600_000),
        max_total,
        max_eta_minutes,
      },
    });
    await tx.groupMember.create({
      data: { group_id: group.id, user_id: userId, diet, excluded_allergens },
    });
    await tx.groupItem.createMany({
      data: cart.items.map((item) => ({
        group_id: group.id,
        user_id: userId,
        dish_id: item.dish_id,
        restaurant_id: group.restaurant_id,
        quantity: item.quantity,
      })),
    });
    await clearCart(tx, cart.id);
    await voidApprovals(tx, userId);
    return { group_id: group.id, token };
  });
}

/** A fresh invitation. The old one stops working, and those who joined stay. */
export async function newLink(userId: string, groupId: string) {
  return getDb().$transaction(async (tx) => {
    const group = await lockGroup(tx, userId, groupId);
    requireOwner(group, userId);
    requireOpen(group);
    const token = newInvite();
    await tx.groupOrder.update({ where: { id: groupId }, data: { token_hash: hashToken(token) } });
    return { group_id: groupId, token };
  });
}

export async function joinGroup(userId: string, token: string) {
  const invalid = () => apiError("not_found", "This invitation is no longer valid");
  return getDb().$transaction(async (tx) => {
    const token_hash = hashToken(token);
    const found = await tx.groupOrder.findUnique({ where: { token_hash }, select: { id: true } });
    if (!found) throw invalid();
    await tx.$queryRaw`SELECT id FROM group_orders WHERE id = ${found.id} FOR UPDATE`;
    // Read again under the lock: the link may just have been replaced or the group ended.
    const group = await tx.groupOrder.findUnique({
      where: { token_hash },
      include: { members: { select: { user_id: true } } },
    });
    if (!group || !isOpen(group)) throw invalid();

    if (!group.members.some((member) => member.user_id === userId)) {
      if (group.members.length >= MAX_MEMBERS) {
        throw apiError("forbidden", "This group order is full");
      }
      // Without a profile there is nothing to check dishes against.
      const profile = await tx.profile.findUnique({ where: { user_id: userId } });
      if (!profile) throw apiError("forbidden", "Finish your profile first");
      await tx.groupMember.create({
        data: { group_id: group.id, user_id: userId, excluded_allergens: [] },
      });
    }
    return { group_id: group.id };
  });
}

export async function viewGroup(userId: string, groupId: string) {
  return groupView(await findGroup(getDb(), userId, groupId), userId);
}

/** The caller's own open group, for the owner's cart panel. */
export async function currentGroup(userId: string) {
  const group = await getDb().groupOrder.findFirst({
    where: { owner_id: userId, closed_at: null, expires_at: { gt: new Date() } },
    include: GROUP_CONTENTS,
  });
  return { group: group && groupView(group, userId) };
}

const ownerProfile = (group: Group): Profile =>
  group.members.find((member) => member.user_id === group.owner_id)!.user.profile!;

/** The group restaurant's menu without what this person cannot eat. */
export async function groupMenu(userId: string, groupId: string) {
  const db = getDb();
  const group = await findGroup(db, userId, groupId);
  requireOpen(group);
  const member = group.members.find((found) => found.user_id === userId)!;
  const eater = eaterOf(member, ownerProfile(group).city);
  const all = await db.dish.findMany({
    where: { restaurant_id: group.restaurant_id },
    orderBy: { id: "asc" },
  });
  const dishes = all.filter((dish) => !safetyProblem(dish, eater));
  return {
    dishes: dishes.map(({ id, name, veg_type, allergens, price }) => ({
      id,
      name,
      veg_type,
      allergens,
      price,
    })),
    hidden_unsafe_dishes: all.length - dishes.length,
  };
}

/** Minutes until these dishes would arrive at the owner's address. */
async function delivery(tx: Tx, profile: Profile, group: Group, lines: { dish: Dish }[]) {
  const inCity = await tx.restaurant.findMany({
    where: { city: profile.city },
    select: { city: true, lat: true, lng: true },
  });
  const to = deliveryPoint(profile, inCity);
  const travel = travelMinutes(group.restaurant, to);
  const eta = etaMinutes(
    lines.map((line) => line.dish.prep_minutes),
    travel,
  );
  return { to, eta };
}

/** Refuses a total or delivery time above what the owner asked for. */
function checkLimits(group: Group, total: number, eta: number | null) {
  if (!withinLimit(total, group.max_total)) {
    throw apiError(
      "budget_exceeded",
      `The total would be ${total} rupees, above the order budget of ${group.max_total}`,
    );
  }
  if (eta !== null && !withinLimit(eta, group.max_eta_minutes)) {
    throw apiError("validation_error", `Delivery would take ${eta} minutes, above the limit`);
  }
}

/** Sets one person's quantity of one dish. Zero removes it. */
export async function setGroupItem(
  userId: string,
  groupId: string,
  { dish_id, quantity, member_id = userId }: z.output<typeof groupItemBody>,
) {
  return getDb().$transaction(async (tx) => {
    const group = await lockGroup(tx, userId, groupId);
    requireOpen(group);
    // The owner may remove someone's dish, but never add to it.
    if (member_id !== userId) {
      requireOwner(group, userId);
      if (quantity > 0) throw apiError("forbidden", "You can only remove another person's dish");
    }
    const member = group.members.find((found) => found.user_id === member_id);
    if (!member) throw apiError("not_found", "No such person in this group");
    const before = member.items.find((item) => item.dish_id === dish_id)?.quantity ?? 0;
    if (quantity === before) return groupView(group, userId);

    const key = { group_id_user_id_dish_id: { group_id: groupId, user_id: member_id, dish_id } };
    if (quantity === 0) {
      // Removing is always allowed.
      await tx.groupItem.delete({ where: key });
    } else {
      const dish = await tx.dish.findUnique({ where: { id: dish_id } });
      if (!dish) throw apiError("not_found", "No such dish");
      if (dish.restaurant_id !== group.restaurant_id) {
        throw apiError("different_restaurant", `This order is from ${group.restaurant.name}`);
      }
      const owner = ownerProfile(group);
      if (quantity > before) {
        const code = dishProblem(dish, group.restaurant, eaterOf(member, owner.city));
        if (code) throw apiError(code, `${dish.name} cannot be ordered: ${code}`);

        const lines = linesOf(group);
        const others = (lines.find((line) => line.dish.id === dish_id)?.quantity ?? 0) - before;
        if (others + quantity > maxItemQuantity()) {
          throw apiError("validation_error", `At most ${maxItemQuantity()} of one dish`);
        }
        const next = [
          ...lines.filter((line) => line.dish.id !== dish_id),
          { dish, quantity: others + quantity },
        ];
        checkLimits(group, totalOf(next), (await delivery(tx, owner, group, next)).eta);
      }
      await tx.groupItem.upsert({
        where: key,
        create: {
          group_id: groupId,
          user_id: member_id,
          dish_id,
          restaurant_id: group.restaurant_id,
          quantity,
        },
        update: { quantity },
      });
    }
    await tx.groupOrder.update({ where: { id: groupId }, data: { version: { increment: 1 } } });
    return groupView(await findGroup(tx, userId, groupId), userId);
  });
}

export async function endGroup(userId: string, groupId: string) {
  return getDb().$transaction(async (tx) => {
    const group = await lockGroup(tx, userId, groupId);
    requireOwner(group, userId);
    if (!group.closed_at) {
      await tx.groupOrder.update({ where: { id: groupId }, data: { closed_at: new Date() } });
    }
    return groupView(await findGroup(tx, userId, groupId), userId);
  });
}

/**
 * Locks every member's profile and then the group, so no allergy or dish can
 * change while the order is checked. Profiles are locked in one order, so two
 * groups sharing people cannot block each other.
 */
async function lockForOrder(tx: Tx, userId: string, groupId: string) {
  const before = await findGroup(tx, userId, groupId);
  requireOwner(before, userId);
  for (const id of before.members.map((member) => member.user_id).sort()) {
    await lockProfile(tx, id);
  }
  const group = await lockGroup(tx, userId, groupId);
  // Someone joined in between: their profile is not locked.
  if (group.members.length !== before.members.length) throw changed();
  return group;
}

/** Every rule for ordering the group now, each dish against the person who added it. */
async function checkGroup(tx: Tx, group: Group) {
  requireOpen(group);
  const profile = ownerProfile(group);
  const lines = linesOf(group);
  if (lines.length === 0) throw apiError("cart_empty", "The group order is empty");
  for (const member of group.members) {
    for (const { dish } of member.items) {
      const code = dishProblem(dish, group.restaurant, eaterOf(member, profile.city));
      if (code) {
        const name = member.user.name ?? "a guest";
        throw apiError(code, `Remove ${dish.name} added by ${name}: it cannot be ordered for them`);
      }
    }
  }
  const total = totalOf(lines);
  const { to, eta } = await delivery(tx, profile, group, lines);
  checkLimits(group, total, eta);
  const items = lines.map(({ dish, quantity }) => ({
    dish_id: dish.id,
    name: dish.name,
    veg_type: dish.veg_type,
    allergens: dish.allergens,
    unit_price: dish.price,
    quantity,
  }));
  return { profile, items, total, to, eta_minutes: eta! };
}

/** What the confirmation was made from: any difference at placement refuses it. */
const fingerprint = (group: Group, items: { dish_id: string; unit_price: number }[]) =>
  JSON.stringify({
    profiles: group.members.map((member) => [member.user_id, member.user.profile!.version]),
    items,
  });

export async function previewGroup(
  userId: string,
  groupId: string,
  { version, acknowledged_total }: z.output<typeof groupPreviewBody>,
) {
  return getDb().$transaction(async (tx) => {
    const group = await lockForOrder(tx, userId, groupId);
    if (version !== group.version) {
      throw apiError("cart_changed", "The dishes just changed. Look again, then review");
    }
    const { profile, items, total, to, eta_minutes } = await checkGroup(tx, group);

    if (acknowledged_total !== undefined && acknowledged_total !== total) {
      throw apiError("total_changed", `The total is ${total} rupees`);
    }
    if (needsConsent(total) && acknowledged_total === undefined) {
      return { status: "consent_required" as const, total, threshold: CONSENT_THRESHOLD };
    }

    const warnings: string[] = [];
    if (overProfileBudget(total, profile.budget)) {
      warnings.push(`The total is above your usual budget of ${profile.budget} rupees`);
    }
    if (to.source === "city_centre") {
      warnings.push(`No location saved: delivery time is to the centre of ${profile.city}`);
    }

    // Only the latest preview of this group can be placed.
    await tx.orderConfirmation.updateMany({
      where: { user_id: userId, used_at: null, snapshot: { path: ["group_id"], equals: groupId } },
      data: { expires_at: new Date() },
    });
    const expires = new Date(
      Math.min(Date.now() + CONFIRMATION_MINUTES * 60_000, group.expires_at.getTime()),
    );
    const confirmation = await tx.orderConfirmation.create({
      data: {
        user_id: userId,
        // The database requires a chat for "genie". No bearer token can use this
        // one: the personal order paths refuse a confirmation with a group_id.
        channel: "mcp",
        cart_version: group.version,
        profile_version: profile.version,
        total,
        snapshot: {
          group_id: groupId,
          fingerprint: fingerprint(group, items),
          // Who added what, kept with the order.
          people: groupView(group, userId).members,
        },
        expires_at: expires,
      },
    });
    return {
      status: "ready" as const,
      confirmation_id: confirmation.id,
      expires_at: expires.toISOString(),
      total,
      eta_minutes,
      address: profile.address,
      warnings,
    };
  });
}

export async function placeGroup(userId: string, groupId: string, confirmationId: string) {
  return getDb().$transaction(async (tx) => {
    const group = await lockForOrder(tx, userId, groupId);
    const confirmation = await tx.orderConfirmation.findFirst({
      where: { id: confirmationId, user_id: userId },
    });
    const snapshot = confirmation?.snapshot as { group_id?: string; fingerprint?: string };
    if (!confirmation || snapshot.group_id !== groupId) {
      throw apiError("confirmation_invalid", "No such confirmation");
    }
    if (confirmation.used_at) {
      throw apiError("confirmation_used", "This order was already placed", {
        order_id: group.order_id!,
      });
    }
    if (confirmation.expires_at <= new Date()) {
      throw apiError("confirmation_expired", "Preview the order again");
    }

    const { profile, items, total, to, eta_minutes } = await checkGroup(tx, group);
    if (
      group.version !== confirmation.cart_version ||
      total !== confirmation.total ||
      fingerprint(group, items) !== snapshot.fingerprint
    ) {
      throw changed();
    }

    await tx.orderConfirmation.update({
      where: { id: confirmationId },
      data: { used_at: new Date() },
    });
    const order = await tx.order.create({
      data: {
        user_id: userId,
        restaurant_id: group.restaurant_id,
        confirmation_id: confirmationId,
        placed_at: new Date(),
        total,
        eta_minutes,
        delivery_address: profile.address,
        delivery_city: profile.city,
        delivery_lat: to.lat,
        delivery_lng: to.lng,
        location_source: to.source,
        items: { create: items },
      },
      include: ORDER_CONTENTS,
    });
    await tx.groupOrder.update({
      where: { id: groupId },
      data: { closed_at: new Date(), order_id: order.id },
    });
    return orderView(order, order.placed_at);
  });
}
