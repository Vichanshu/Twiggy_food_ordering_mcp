import { describe, expect, test } from "vitest";
import {
  applyEvent,
  asksAboutCart,
  type ChatEvent,
  hasNewItems,
  isOutdated,
  type Item,
  readEvents,
} from "./chat-view.ts";

const encode = (text: string) => new TextEncoder().encode(text);
const data = (event: object) => `data: ${JSON.stringify(event)}\n\n`;

function streamOf(pieces: string[], { close = true } = {}) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(encode(piece));
      if (close) controller.close();
    },
  });
}

async function read(stream: ReadableStream<Uint8Array>) {
  const events: ChatEvent[] = [];
  const finished = await readEvents(stream, (event) => events.push(event), 50);
  return { finished, events };
}

describe("reading the stream", () => {
  const text = data({ type: "token", text: "₹286" });
  const done = data({ type: "done" });

  test("events split across chunks arrive whole", async () => {
    const all = text + done;
    const { finished, events } = await read(streamOf([all.slice(0, 9), all.slice(9)]));
    expect(finished).toBe(true);
    expect(events).toEqual([{ type: "token", text: "₹286" }]);
  });

  test("a stream that ends early is not finished", async () => {
    expect((await read(streamOf([text]))).finished).toBe(false);
  });

  test("a stream that stalls is given up", async () => {
    const { finished, events } = await read(streamOf([text], { close: false }));
    expect(finished).toBe(false);
    expect(events).toHaveLength(1);
  });
});

test("text is joined into one reply, and a tool call starts a new one", () => {
  const events: ChatEvent[] = [
    { type: "token", text: "Let me " },
    { type: "token", text: "look." },
    { type: "tool_call", id: "1", name: "search_restaurants", arguments: {} },
    { type: "tool_result", id: "1", name: "search_restaurants", ok: true, summary: "2 found" },
    { type: "token", text: "Found two." },
  ];
  expect(events.reduce<Item[]>(applyEvent, [])).toEqual([
    { kind: "genie", text: "Let me look." },
    { kind: "tool", id: "1", name: "search_restaurants", ok: true, summary: "2 found" },
    { kind: "genie", text: "Found two." },
  ]);
});

test("a question is outdated once it expires or the cart changes", () => {
  const question = {
    type: "consent_required" as const,
    question_id: "q1",
    expires_at: "2026-01-01T10:00:00Z",
    total: 2500,
    cart_version: 4,
  };
  const before = Date.parse("2026-01-01T09:59:00Z");
  expect(isOutdated(question, 4, before)).toBe(false);
  expect(isOutdated(question, undefined, before)).toBe(false);
  expect(isOutdated(question, 5, before)).toBe(true);
  expect(isOutdated(question, 4, before + 120_000)).toBe(true);
});

test("the cart is shown when something is put in it, not on every change", () => {
  const two = [{ dish_id: "D1", quantity: 2 }];
  expect(hasNewItems(undefined, two)).toBe(true);
  expect(hasNewItems([], two)).toBe(true);
  expect(hasNewItems([{ dish_id: "D1", quantity: 1 }], two)).toBe(true);
  expect(hasNewItems([{ dish_id: "D2", quantity: 2 }], two)).toBe(true);
  expect(hasNewItems(two, two)).toBe(false);
  expect(hasNewItems(two, [{ dish_id: "D1", quantity: 1 }])).toBe(false);
  expect(hasNewItems(two, [])).toBe(false);
});

test("a question about the cart is recognised", () => {
  expect(asksAboutCart("What is in my Cart?")).toBe(true);
  expect(asksAboutCart("show the basket")).toBe(true);
  expect(asksAboutCart("a cartload of dosas")).toBe(false);
});
