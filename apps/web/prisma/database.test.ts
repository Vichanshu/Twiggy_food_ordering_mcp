import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";
import { seed } from "./seed-data";

// Needs a Postgres server on this machine, for example:
// TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres
const serverUrl = process.env.TEST_DATABASE_URL;
const webDir = fileURLToPath(new URL("..", import.meta.url));

// Tests create and drop a database, so only a local server is ever accepted.
function assertLocal(url: URL) {
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!local || url.searchParams.has("host") || url.searchParams.has("hostaddr")) {
    throw new Error(`TEST_DATABASE_URL must be a local server, not ${url.host}`);
  }
}

const connect = (url: string) =>
  new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

describe.skipIf(!serverUrl)("database", () => {
  const name = `twiggy_test_${randomBytes(6).toString("hex")}`;
  let server: PrismaClient;
  let db: PrismaClient;
  let url: string;

  const prisma = (...args: string[]) =>
    execFileSync("npx", ["prisma", ...args], {
      cwd: webDir,
      env: { ...process.env, DIRECT_URL: url },
      encoding: "utf8",
    });

  beforeAll(async () => {
    const target = new URL(serverUrl!);
    assertLocal(target);
    server = connect(target.href);
    await server.$executeRawUnsafe(`CREATE DATABASE ${name}`);
    target.pathname = `/${name}`;
    url = target.href;
    db = connect(url);

    // Stands in for LangGraph's tables, which migrations must not touch.
    await db.$executeRawUnsafe("CREATE SCHEMA langgraph");
    await db.$executeRawUnsafe("CREATE TABLE langgraph.checkpoints (id text)");

    prisma("migrate", "deploy");
    await seed(db);
    await createUsers();
  }, 180_000);

  afterAll(async () => {
    await db?.$disconnect();
    await server?.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await server?.$disconnect();
  });

  const soon = () => new Date(Date.now() + 60_000);

  // Two users, each with a conversation and a confirmation on both channels.
  async function createUsers() {
    for (const who of ["asha", "ravi"]) {
      await db.user.create({ data: { id: who } });
      await db.conversation.create({ data: { id: `chat-${who}`, user_id: who } });
      await db.orderConfirmation.create({ data: confirmation(who, "genie", `genie-${who}`) });
      await db.orderConfirmation.create({ data: confirmation(who, "mcp", `mcp-${who}`) });
    }
  }

  function confirmation(who: string, channel: "mcp" | "genie", id?: string) {
    return {
      id,
      user_id: who,
      channel,
      conversation_id: channel === "genie" ? `chat-${who}` : null,
      cart_version: 1,
      profile_version: 1,
      total: 343,
      snapshot: {},
      expires_at: soon(),
    };
  }

  function order(who: string, confirmationId: string) {
    return {
      user_id: who,
      restaurant_id: "R001",
      confirmation_id: confirmationId,
      total: 343,
      eta_minutes: 30,
      delivery_city: "Bengaluru",
      delivery_lat: 12.97,
      delivery_lng: 77.59,
      location_source: "city_centre" as const,
    };
  }

  /** Expects the write to fail because of the named rule. */
  async function refusedBy(rule: string, write: PromiseLike<unknown>) {
    const error = await Promise.resolve(write).then(
      () => null,
      (failure: Error & { meta?: unknown }) => failure,
    );
    expect(error, `${rule} did not refuse the write`).not.toBeNull();
    expect(`${error!.message} ${JSON.stringify(error!.meta)}`).toContain(rule);
  }

  test("seeding again adds nothing and the data still matches", async () => {
    await expect(seed(db)).resolves.toEqual({
      restaurants: 120,
      closed: 9,
      dishes: 3000,
      dishesPerRestaurant: { min: 25, max: 25 },
    });
  }, 60_000);

  test("a failed verification leaves the database as it was", async () => {
    const price = (await db.dish.findUniqueOrThrow({ where: { id: "D0001" } })).price;
    await db.dish.update({ where: { id: "D0001" }, data: { price: price + 1 } });
    await db.dish.delete({ where: { id: "D3000" } });

    await expect(seed(db)).rejects.toThrow("D0001 differs");
    // The missing dish was not left behind by the failed run.
    expect(await db.dish.findUnique({ where: { id: "D3000" } })).toBeNull();

    await db.dish.update({ where: { id: "D0001" }, data: { price } });
    await seed(db);
  }, 60_000);

  test("an evaluator user needs no email, password, name or address", async () => {
    const user = await db.user.create({
      data: {
        profile: { create: { city: "Pune", diet: "veg", allergens: ["peanut"] } },
        auth_tokens: { create: { token_hash: "eval", channel: "mcp" } },
        cart: { create: {} },
      },
      include: { profile: true },
    });
    expect(user.profile).toMatchObject({ budget: 500, version: 1, address: null, lat: null });

    await refusedBy("users_login_complete", db.user.create({ data: { email: "a@example.com" } }));
  });

  test("tokens: unique hash, expiry and conversation rules", async () => {
    const token = { user_id: "asha", token_hash: "h1", channel: "mcp" as const };
    await db.authToken.create({ data: token });
    await refusedBy("token_hash", db.authToken.create({ data: token }));

    await refusedBy(
      "auth_tokens_expiry_required",
      db.authToken.create({ data: { ...token, token_hash: "h2", channel: "session" } }),
    );
    const genie = { user_id: "asha", channel: "genie" as const, expires_at: soon() };
    await refusedBy(
      "auth_tokens_conversation_is_genie",
      db.authToken.create({ data: { ...genie, token_hash: "h3" } }),
    );
    await refusedBy(
      "auth_tokens_conversation_id_user_id_fkey",
      db.authToken.create({ data: { ...genie, token_hash: "h4", conversation_id: "chat-ravi" } }),
    );
  });

  test("a user has one cart, holding dishes of one restaurant", async () => {
    await db.cart.create({ data: { id: "cart", user_id: "asha", restaurant_id: "R001" } });
    await refusedBy("user_id", db.cart.create({ data: { user_id: "asha" } }));

    const item = { cart_id: "cart", dish_id: "D0001", restaurant_id: "R001", quantity: 1 };
    await db.cartItem.create({ data: item });
    // D0026 belongs to R002.
    await refusedBy(
      "cart_items_dish_id_restaurant_id_fkey",
      db.cartItem.create({ data: { ...item, dish_id: "D0026" } }),
    );
    await refusedBy(
      "cart_items_cart_id_restaurant_id_fkey",
      db.cartItem.create({ data: { ...item, dish_id: "D0026", restaurant_id: "R002" } }),
    );
    await refusedBy(
      "cart_items_quantity_positive",
      db.cartItem.create({ data: { ...item, dish_id: "D0002", quantity: 0 } }),
    );
    await refusedBy(
      "carts_max_total_positive",
      db.cart.update({ where: { id: "cart" }, data: { max_total: 0 } }),
    );
  });

  test("invalid catalogue values are refused", async () => {
    const dish = await db.dish.findUniqueOrThrow({ where: { id: "D0001" } });
    await refusedBy(
      "dishes_spice_level_range",
      db.dish.create({ data: { ...dish, id: "X1", spice_level: 6 } }),
    );
    await refusedBy(
      "restaurants_price_band_range",
      db.restaurant.update({ where: { id: "R001" }, data: { price_band: 5 } }),
    );
  });

  test("only Genie confirmations and consents have a conversation", async () => {
    const consent = {
      user_id: "asha",
      channel: "mcp" as const,
      cart_version: 1,
      profile_version: 1,
      total: 2001,
      expires_at: soon(),
    };
    // External clients need no conversation.
    await db.highValueConsent.create({ data: consent });
    await refusedBy(
      "high_value_consents_conversation_is_genie",
      db.highValueConsent.create({ data: { ...consent, channel: "genie" } }),
    );
    await refusedBy(
      "order_confirmations_conversation_is_genie",
      db.orderConfirmation.create({
        data: { ...confirmation("asha", "mcp"), conversation_id: "chat-asha" },
      }),
    );
    await refusedBy(
      "high_value_consents_conversation_id_user_id_fkey",
      db.highValueConsent.create({
        data: { ...consent, channel: "genie", conversation_id: "chat-ravi" },
      }),
    );
  });

  test("questions and approvals stay with their user and conversation", async () => {
    const question = {
      user_id: "asha",
      conversation_id: "chat-asha",
      type: "confirmation" as const,
      confirmation_id: "genie-asha",
      cart_version: 1,
      profile_version: 1,
      total: 343,
      expires_at: soon(),
    };
    await refusedBy(
      "approval_questions_confirmation_id_user_id_conversation_id_fkey",
      db.approvalQuestion.create({ data: { ...question, confirmation_id: "genie-ravi" } }),
    );
    await refusedBy(
      "approval_questions_confirmation_matches_type",
      db.approvalQuestion.create({ data: { ...question, confirmation_id: null } }),
    );

    await db.approvalQuestion.create({ data: question });
    await refusedBy("conversation_id", db.approvalQuestion.create({ data: question }));
    // A closed question leaves room for a new one.
    await db.approvalQuestion.updateMany({ data: { status: "closed" } });
    await db.approvalQuestion.create({ data: question });

    const approval = { user_id: "asha", conversation_id: "chat-asha", expires_at: soon() };
    await refusedBy(
      "genie_approvals_confirmation_id_user_id_conversation_id_fkey",
      db.genieApproval.create({ data: { ...approval, confirmation_id: "mcp-asha" } }),
    );
    await db.genieApproval.create({ data: { ...approval, confirmation_id: "genie-asha" } });
  });

  test("one confirmation makes one order, and history ignores price changes", async () => {
    await refusedBy(
      "orders_confirmation_id_user_id_fkey",
      db.order.create({ data: order("asha", "mcp-ravi") }),
    );

    const dish = await db.dish.findUniqueOrThrow({ where: { id: "D0001" } });
    const placed = await db.order.create({
      data: {
        ...order("asha", "mcp-asha"),
        items: {
          create: {
            dish_id: dish.id,
            name: dish.name,
            veg_type: dish.veg_type,
            allergens: dish.allergens,
            unit_price: dish.price,
            quantity: 1,
          },
        },
      },
    });
    await refusedBy("confirmation_id", db.order.create({ data: order("asha", "mcp-asha") }));

    await db.dish.update({ where: { id: dish.id }, data: { price: dish.price + 100 } });
    const item = await db.orderItem.findFirstOrThrow({ where: { order_id: placed.id } });
    expect(item.unit_price).toBe(dish.price);
    await db.dish.update({ where: { id: dish.id }, data: { price: dish.price } });

    // Order history keeps its user.
    await refusedBy("orders_", db.user.delete({ where: { id: "asha" } }));
  });

  test("the migrations match the schema, keep the hand-written SQL and skip langgraph", async () => {
    // Exits with an error if the database and schema.prisma differ.
    prisma("migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--exit-code");

    const index = await db.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE indexname = 'approval_questions_one_open_per_conversation'`;
    expect(index[0].indexdef).toContain("WHERE");

    const tables = await db.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables WHERE table_schema = 'langgraph'`;
    expect(tables).toEqual([{ table_name: "checkpoints" }]);
  }, 60_000);

  test("a server on another machine is never accepted", () => {
    for (const unsafe of [
      "postgresql://u:p@ep-example.aws.neon.tech/neondb",
      "postgresql://u:p@localhost/postgres?host=ep-example.aws.neon.tech",
    ]) {
      expect(() => assertLocal(new URL(unsafe))).toThrow("local server");
    }
  });
});
