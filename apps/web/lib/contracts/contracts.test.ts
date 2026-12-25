import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { evalTokenBody, profilePatchBody, signupBody } from "./auth";
import { dish, restaurant, searchQuery } from "./catalog";
import { chatBody, chatEvent } from "./chat";
import { errorResponse } from "./common";
import { endpoints } from "./endpoints";
import { buildOpenApi } from "./openapi";
import {
  cartItemBody,
  cartResponse,
  orderResponse,
  placeOrderBody,
  previewBody,
  previewResponse,
} from "./orders";

const root = new URL("../../../../", import.meta.url);
const readText = (path: string) => readFileSync(new URL(path, root), "utf8");
const readJson = (path: string) => JSON.parse(readText(path));
const mock = (name: string) => readJson(`contracts/mocks/${name}.json`);
type InputCase = { why: string; input: unknown; valid: boolean };
type BrokenResponse = { why: string; mock: string; change: object };
const cases: {
  inputs: Record<string, InputCase[]>;
  invalid_responses: BrokenResponse[];
} = readJson("contracts/cases.json");

// Tests expect the default quantity limit, whatever this machine has configured.
beforeEach(() => {
  vi.stubEnv("MAX_ITEM_QUANTITY", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("example responses", () => {
  test.each(endpoints)("$method $path matches its schema", (endpoint) => {
    const example = mock(endpoint.mock);
    // A stream's example is a list of events.
    const values = Array.isArray(example) ? example : [example];
    for (const value of values) endpoint.response.parse(value);
  });

  test("the consent preview and the error example match", () => {
    previewResponse.parse(mock("preview-consent"));
    errorResponse.parse(mock("error"));
  });

  test("the chat example shows every kind of event", () => {
    const shown = mock("chat-events").map((event: { type: string }) => event.type);
    const types = chatEvent.options.map((option) => option.shape.type.value);
    expect(new Set(shown)).toEqual(new Set(types));
  });
});

describe("shared cases", () => {
  const inputs = { add_to_cart: cartItemBody, preview_order: previewBody, place_order: placeOrderBody };
  for (const [tool, schema] of Object.entries(inputs)) {
    test.each(cases.inputs[tool])(`${tool}: $why`, ({ input, valid }) => {
      expect(schema.safeParse(input).success).toBe(valid);
    });
  }

  const responses = {
    cart: cartResponse,
    "preview-ready": previewResponse,
    "preview-consent": previewResponse,
    order: orderResponse,
  };
  test.each(cases.invalid_responses)("refuses $why", (broken) => {
    const name = broken.mock as keyof typeof responses;
    expect(responses[name].safeParse({ ...mock(name), ...broken.change }).success).toBe(false);
  });
});

describe("dataset fields", () => {
  // Fields the server works out. Every other field is copied from the dataset.
  const computed = ["eta_minutes", "open_now"];
  // Dataset fields that are never returned.
  const hidden = ["description", "lat", "lng"];

  test.each<[string, typeof dish | typeof restaurant]>([
    ["dishes", dish],
    ["restaurants", restaurant],
  ])("every record in %s fits the response schema", (file, schema) => {
    const records: Record<string, unknown>[] = readJson(`data/twiggy_genie_v1/${file}.json`);
    const fields = Object.keys(schema.shape).filter((name) => !computed.includes(name));
    const sourceFields = Object.keys(records[0]).filter((name) => !hidden.includes(name));
    expect(fields.sort()).toEqual(sourceFields.sort());

    for (const record of records) {
      const returned = Object.fromEntries(fields.map((name) => [name, record[name]]));
      // The computed fields are filled with placeholders.
      schema.parse({ ...returned, eta_minutes: 1, ...(file === "restaurants" && { open_now: true }) });
    }
  });

  test("example dishes copy the dataset exactly", () => {
    const dishes: { id: string }[] = readJson("data/twiggy_genie_v1/dishes.json");
    for (const name of ["menu", "search"]) {
      const example = mock(name);
      const shown = example.dishes ?? example.restaurants[0].dishes;
      for (const { eta_minutes, ...copy } of shown) {
        expect(eta_minutes).toBeGreaterThan(0);
        expect(copy).toEqual(dishes.find((source) => source.id === copy.id));
      }
    }
  });
});

describe("safety of the order flow", () => {
  const find = (path: string) => endpoints.filter((endpoint) => endpoint.path === path);

  test("preview and placement need a bearer token, not a browser cookie", () => {
    expect(find("/api/orders/preview")[0].auth).toBe("token");
    expect(find("/api/orders").find((e) => e.method === "post")?.auth).toBe("token");
  });

  test("consent and approval are internal, token creation needs a signed-in browser", () => {
    expect(find("/api/internal/orders/consent")[0].auth).toBe("internal");
    expect(find("/api/internal/orders/approve")[0].auth).toBe("internal");
    expect(find("/api/auth/tokens")[0].auth).toBe("session");
    expect(find("/api/auth/tokens/revoke")[0].auth).toBe("session");
  });

  test("the browser never receives a confirmation id", () => {
    expect(JSON.stringify(mock("chat-events"))).not.toContain("confirmation_id");
    expect(JSON.stringify(mock("conversation-detail"))).not.toContain("confirmation_id");
  });

  test.each(["consent", "confirm", "reject"])("%s must name the question it answers", (action) => {
    const press = { conversation_id: "conv_01", action };
    expect(chatBody.safeParse({ ...press, question_id: "q_01" }).success).toBe(true);
    expect(chatBody.safeParse(press).success).toBe(false);
    expect(chatBody.safeParse({ ...press, question_id: "" }).success).toBe(false);
    // A click carries no cart state: the server keeps that with the question.
    const extra = { ...press, question_id: "q_01", total: 915 };
    expect(chatBody.safeParse(extra).success).toBe(false);
  });

  test("every approval question has its own id and an expiry", () => {
    const events: { type: string; question_id?: string }[] = mock("chat-events");
    const questions = events.filter((event) => event.type.endsWith("_required"));
    expect(new Set(questions.map((question) => question.question_id)).size).toBe(2);

    for (const question of questions) {
      expect(chatEvent.safeParse(question).success).toBe(true);
      expect(chatEvent.safeParse({ ...question, question_id: undefined }).success).toBe(false);
    }
  });

  test("placing an order still takes only the confirmation id", () => {
    const body = { confirmation_id: "conf_01", question_id: "q_01" };
    expect(placeOrderBody.safeParse(body).success).toBe(false);
  });

  test("no request lets the caller choose the user", () => {
    expect(JSON.stringify(buildOpenApi().paths)).not.toContain("user_id");
  });
});

describe("request rules", () => {
  test("signup needs a city and diet, the evaluator needs no account fields", () => {
    const account = { email: "a@example.com", password: "long-enough", name: "A" };
    expect(signupBody.safeParse(account).success).toBe(false);
    expect(signupBody.safeParse({ ...account, city: "Pune", diet: "veg" }).success).toBe(true);
    expect(evalTokenBody.safeParse({ diet: "veg", city: "Pune", ...account }).success).toBe(false);
  });

  test("a left-out quantity adds one, and set keeps needing a number", () => {
    expect(cartItemBody.parse({ dish_id: "D0001" })).toMatchObject({ mode: "add", quantity: 1 });
    expect(cartItemBody.safeParse({ dish_id: "D0001", mode: "set" }).success).toBe(false);
  });

  test("only confirmation_used carries an order_id, and always does", () => {
    const error = (code: string, order_id?: string) =>
      errorResponse.safeParse({ code, message: "m", ...(order_id && { order_id }) }).success;
    expect([error("confirmation_used", "ord_01"), error("unauthorized")]).toEqual([true, true]);
    expect([error("confirmation_used"), error("unauthorized", "ord_01")]).toEqual([false, false]);
  });

  test.each(["veg", "jain", "eggetarian", "nonveg"])(
    "the evaluator body from the brief is accepted flat or wrapped (%s)",
    (diet) => {
      const profile = { diet, allergens: ["peanut"], city: "Pune", budget: 500 };
      expect(evalTokenBody.parse(profile)).toEqual(profile);
      expect(evalTokenBody.parse({ profile })).toEqual(profile);
    },
  );

  test("the evaluator body needs no more than diet and city", () => {
    expect(evalTokenBody.parse({ diet: "veg", city: "Pune" })).toEqual({
      diet: "veg",
      city: "Pune",
      allergens: [],
      budget: 500,
    });
  });

  test("the evaluator answers 200 with only a token", () => {
    const endpoint = endpoints.find((e) => e.path === "/api/eval/token");
    expect(endpoint?.status).toBe(200);
    expect(endpoint?.response.safeParse({ token: "t", user_id: "u" }).success).toBe(false);
  });

  test("a misspelled field is refused, never dropped", () => {
    const misspelled = { diet: "veg", city: "Pune", allergen: ["peanut"] };
    expect(evalTokenBody.safeParse(misspelled).success).toBe(false);
    expect(profilePatchBody.safeParse({ allergen: [] }).success).toBe(false);
  });

  test("the quantity limit is 100 unless configured", () => {
    const line = (quantity: number) => cartItemBody.safeParse({ dish_id: "D0001", quantity }).success;
    expect([line(100), line(101)]).toEqual([true, false]);

    vi.stubEnv("MAX_ITEM_QUANTITY", "250");
    expect([line(250), line(251)]).toEqual([true, false]);
  });

  test("search defaults and page limit", () => {
    expect(searchQuery.parse({})).toMatchObject({ page: 1, limit: 10, sort_by: "eta", open_only: true });
    expect(searchQuery.parse({ open_only: "false", max_price: "300" })).toMatchObject({
      open_only: false,
      max_price: 300,
    });
    expect(searchQuery.safeParse({ limit: "51" }).success).toBe(false);
  });
});

test("contracts/openapi.json is up to date (npm run openapi)", async () => {
  const openapi = `${JSON.stringify(buildOpenApi(), null, 2)}\n`;
  await expect(openapi).toMatchFileSnapshot("../../../../contracts/openapi.json");
});

test("docs/API.md shows every endpoint and example response", () => {
  const docs = readText("docs/API.md");
  for (const { method, path } of endpoints) {
    expect(docs).toContain(`### \`${method.toUpperCase()} ${path}\``);
  }

  const shown = [...docs.matchAll(/```json\n([\s\S]*?)```/g)].map(([, block]) =>
    JSON.stringify(JSON.parse(block)),
  );
  for (const file of readdirSync(new URL("contracts/mocks/", root))) {
    expect(shown, file).toContain(JSON.stringify(readJson(`contracts/mocks/${file}`)));
  }
});
