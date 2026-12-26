import { expect, test, vi } from "vitest";
import { type Order, orderEvents } from "@/lib/order-events";

const order = (status: Order["status"]) => ({ id: "o1", status }) as Order;
const FAST = { tickMs: 5, lifetimeMs: 10_000 };

/** A read that returns these statuses in turn, then repeats the last. */
function reads(...statuses: Order["status"][]) {
  let next = 0;
  return vi.fn(async () => order(statuses[Math.min(next++, statuses.length - 1)]));
}

const sent = (text: string) =>
  [...text.matchAll(/^data: (.*)$/gm)].map((match) => JSON.parse(match[1]).status);

const text = (stream: ReadableStream) => new Response(stream).text();

test("sends the order at once, then only changes, and ends when delivered", async () => {
  const read = reads("PLACED", "ACCEPTED", "ACCEPTED", "DELIVERED");
  const output = await text(orderEvents(order("PLACED"), read, new AbortController().signal, FAST));

  expect(output.startsWith("retry: 1000\n\ndata: ")).toBe(true);
  expect(sent(output)).toEqual(["PLACED", "ACCEPTED", "DELIVERED"]);
  expect(output).toContain(": waiting\n\n");
  expect(read).toHaveBeenCalledTimes(4);
});

test("a finished order is sent once and never read again", async () => {
  const read = reads("CANCELLED");
  const output = await text(orderEvents(order("CANCELLED"), read, new AbortController().signal, FAST));

  expect(sent(output)).toEqual(["CANCELLED"]);
  expect(read).not.toHaveBeenCalled();
});

test("ends after its lifetime, for the browser to reconnect", async () => {
  const limits = { tickMs: 5, lifetimeMs: 20 };
  const output = await text(
    orderEvents(order("PLACED"), reads("PLACED"), new AbortController().signal, limits),
  );

  expect(sent(output)).toEqual(["PLACED"]);
});

test("a failed read ends the stream", async () => {
  const read = async () => {
    throw new Error("signed out");
  };
  const output = await text(orderEvents(order("PLACED"), read, new AbortController().signal, FAST));

  expect(sent(output)).toEqual(["PLACED"]);
});

test.each(["request aborted", "stream cancelled"])("stops reading when the %s", async (how) => {
  const read = reads("PLACED");
  const request = new AbortController();
  const reader = orderEvents(order("PLACED"), read, request.signal, FAST).getReader();
  await reader.read();

  if (how === "request aborted") request.abort();
  else await reader.cancel();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const calls = read.mock.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 30));

  expect(read.mock.calls.length).toBe(calls);
});
