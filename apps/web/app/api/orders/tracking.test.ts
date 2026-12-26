import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { POST as evalToken } from "@/app/api/eval/token/route";
import { POST as cancel } from "@/app/api/orders/[id]/cancel/route";
import { GET as events } from "@/app/api/orders/[id]/events/route";
import { GET as track } from "@/app/api/orders/[id]/route";
import { GET as list } from "@/app/api/orders/route";
import type { PrismaClient } from "@/generated/prisma/client";
import { hashToken, newToken } from "@/lib/auth/tokens";
import { orderListResponse, orderResponse } from "@/lib/contracts/orders";
import { resetRateLimits } from "@/lib/rate-limit";
import { createTestDatabase, testServerUrl } from "@/lib/test-database";

const START = new Date("2026-12-25T13:00:00Z");
type Headers = Record<string, string>;

describe.skipIf(!testServerUrl)("order history, tracking and cancellation", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: PrismaClient;

  beforeAll(async () => {
    // .env may name a real database. The routes must only ever see the test one.
    vi.stubEnv("DATABASE_URL", "");
    database = await createTestDatabase();
    db = database.db;
    vi.stubEnv("DATABASE_URL", database.url);

    await db.restaurant.create({
      data: {
        id: "R1", city: "Pune", is_open: true, name: "Kitchen", cuisine: "x", description: "x",
        lat: 18.5, lng: 73.8, rating: 4, open_hours: "00:00-23:59", price_band: 1,
      },
    });
    await db.dish.create({
      data: {
        id: "PLAIN", price: 100, prep_minutes: 10, restaurant_id: "R1", veg_type: "veg",
        jain_friendly: false, allergens: [], name: "PLAIN", spice_level: 1, rating: 4,
      },
    });
  }, 180_000);

  afterAll(async () => {
    await database?.drop();
  });

  beforeEach(() => {
    resetRateLimits();
    // Only the date is faked, so the database keeps its real timers.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(START);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const at = (seconds: number) => vi.setSystemTime(new Date(START.getTime() + seconds * 1000));

  async function user() {
    resetRateLimits();
    const response = await evalToken(
      new Request("http://localhost/api", { method: "POST", body: JSON.stringify({ diet: "veg", city: "Pune" }) }),
    );
    const { token } = await response.json();
    const row = await db.authToken.findUniqueOrThrow({ where: { token_hash: hashToken(token) } });
    return { id: row.user_id, auth: { authorization: `Bearer ${token}` } };
  }

  /** An order placed at START, written directly: placing is tested elsewhere. */
  async function order(userId: string, id: string) {
    const confirmation = await db.orderConfirmation.create({
      data: {
        user_id: userId, channel: "mcp", cart_version: 0, profile_version: 0, total: 100,
        snapshot: {}, expires_at: START,
      },
    });
    await db.order.create({
      data: {
        id, user_id: userId, restaurant_id: "R1", confirmation_id: confirmation.id, total: 200,
        eta_minutes: 57, delivery_city: "Pune", delivery_lat: 18.5, delivery_lng: 73.8,
        location_source: "city_centre", placed_at: START,
        items: {
          create: {
            dish_id: "PLAIN", name: "Plain", veg_type: "veg", allergens: [], unit_price: 100,
            quantity: 2,
          },
        },
      },
    });
    return id;
  }

  const context = (id: string) => ({ params: Promise.resolve({ id }) });

  async function read(response: Response) {
    return { status: response.status, body: await response.json() };
  }

  const trackOne = async (headers: Headers, id: string) =>
    read(await track(new Request("http://localhost/api", { headers }), context(id)));

  const cancelOne = async (headers: Headers, id: string) =>
    read(
      await cancel(new Request("http://localhost/api", { method: "POST", headers }), context(id)),
    );

  const listPage = async (headers: Headers, query = "") =>
    read(await list(new Request(`http://localhost/api/orders${query}`, { headers })));

  async function cookieFor(userId: string): Promise<Headers> {
    const { token, row } = newToken("session");
    await db.authToken.create({ data: { user_id: userId, ...row } });
    return { cookie: `session=${token}`, host: "localhost" };
  }

  test("tracks an order through its statuses", async () => {
    const { id, auth } = await user();
    await order(id, "moving");
    at(300);
    const { status, body } = await trackOne(auth, "moving");
    expect(status).toBe(200);
    expect(orderResponse.parse(body)).toMatchObject({
      status: "OUT_FOR_DELIVERY", total: 200, eta_minutes: 57,
      items: [{ dish_id: "PLAIN", quantity: 2, line_total: 200 }],
    });
    expect(body.timeline.map((step: { status: string }) => step.status)).toEqual([
      "PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY",
    ]);
  });

  test("the configured times are used", async () => {
    const { id, auth } = await user();
    await order(id, "quick");
    vi.stubEnv("ORDER_STATUS_SECONDS", "1,2,3,4");
    at(4);
    expect((await trackOne(auth, "quick")).body.status).toBe("DELIVERED");
    vi.stubEnv("ORDER_STATUS_SECONDS", "30,120,240,420");
  });

  test("cancels while accepted and keeps it cancelled", async () => {
    const { id, auth } = await user();
    await order(id, "early");
    at(119);
    const { status, body } = await cancelOne(auth, "early");
    expect(status).toBe(200);
    expect(orderResponse.parse(body).status).toBe("CANCELLED");

    at(1000);
    expect((await trackOne(auth, "early")).body).toEqual(body);
    expect((await cancelOne(auth, "early")).body.code).toBe("cancel_not_allowed");
  });

  test("refuses from the moment it is being prepared", async () => {
    const { id, auth } = await user();
    await order(id, "late");
    at(120);
    const answer = await cancelOne(auth, "late");
    expect(answer).toMatchObject({ status: 409, body: { code: "cancel_not_allowed" } });
    expect((await db.order.findUniqueOrThrow({ where: { id: "late" } })).cancelled_at).toBeNull();
  });

  test("simultaneous cancellations succeed once", async () => {
    const { id, auth } = await user();
    await order(id, "raced");
    const answers = await Promise.all(Array.from({ length: 5 }, () => cancelOne(auth, "raced")));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409, 409, 409, 409]);
  });

  test("another user's order does not exist", async () => {
    const asha = await user();
    const ravi = await user();
    await order(asha.id, "ashas");
    for (const answer of [
      await trackOne(ravi.auth, "ashas"),
      await cancelOne(ravi.auth, "ashas"),
      await trackOne(asha.auth, "nothing"),
    ]) {
      expect(answer).toMatchObject({ status: 404, body: { code: "not_found" } });
    }
    expect((await listPage(ravi.auth)).body.orders).toEqual([]);
    expect((await trackOne(asha.auth, "ashas")).body.status).toBe("PLACED");
  });

  test("pages are stable when orders share a time", async () => {
    const { id, auth } = await user();
    for (const name of ["p-b", "p-d", "p-a", "p-c"]) await order(id, name);
    await order(id, "p-older");
    await db.order.update({ where: { id: "p-older" }, data: { placed_at: new Date(0) } });

    const seen: string[] = [];
    for (const [page, more] of [[1, true], [2, true], [3, false]] as const) {
      const { body } = await listPage(auth, `?page=${page}&limit=2`);
      expect(orderListResponse.parse(body)).toMatchObject({ total: 5, has_more: more });
      seen.push(...body.orders.map((each: { id: string }) => each.id));
    }
    expect(seen).toEqual(["p-d", "p-c", "p-b", "p-a", "p-older"]);
    expect((await listPage(auth, "?limit=51")).body.code).toBe("validation_error");
  });

  test("a browser needs its own origin to cancel; a bearer token does not", async () => {
    const { id, auth } = await user();
    await order(id, "web");
    const cookie = await cookieFor(id);
    expect((await trackOne(cookie, "web")).status).toBe(200);
    for (const headers of [cookie, { ...cookie, origin: "https://evil.example" }]) {
      expect((await cancelOne(headers, "web")).body.code).toBe("forbidden");
    }
    expect((await cancelOne({ ...cookie, origin: "http://localhost" }, "web")).status).toBe(200);

    await order(id, "mcp");
    const fromClient = { ...auth, origin: "https://client.example" };
    expect((await cancelOne(fromClient, "mcp")).status).toBe(200);
    expect((await trackOne({}, "mcp")).status).toBe(401);
  });

  test("the event stream is for the signed-in owner only", async () => {
    const owner = await user();
    const other = await user();
    await order(owner.id, "ev1");

    async function session(userId: string) {
      const { token, row } = newToken("session");
      await db.authToken.create({ data: { ...row, user_id: userId } });
      return { cookie: `session=${token}` };
    }
    const open = (headers: Headers) =>
      events(new Request("http://localhost/api/orders/ev1/events", { headers }), {
        params: Promise.resolve({ id: "ev1" }),
      });

    expect((await open({})).status).toBe(401);
    // The contract is a browser session: an MCP token is not enough.
    expect((await open(owner.auth)).status).toBe(401);
    expect((await open(await session(other.id))).status).toBe(404);

    // Delivered already, so the stream sends it once and ends.
    at(500);
    const response = await open(await session(owner.id));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("cache-control")).toContain("no-store");
    const data = /^data: (.*)$/m.exec(await response.text())![1];
    expect(orderResponse.parse(JSON.parse(data)).status).toBe("DELIVERED");
  });
});
