import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { watchOrder } from "@/lib/order-watch";

/** Stands in for the browser's EventSource; the test fires its events. */
class FakeSource {
  static CLOSED = 2;
  static all: FakeSource[] = [];
  readyState = 0;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onerror?: () => void;

  constructor(public url: string) {
    FakeSource.all.push(this);
  }

  close() {
    this.readyState = FakeSource.CLOSED;
  }

  send(status: string) {
    this.onmessage?.({ data: JSON.stringify({ id: "o1", status }) });
  }
}

beforeEach(() => {
  FakeSource.all = [];
  vi.stubGlobal("EventSource", FakeSource);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function watch(status = "PLACED") {
  const seen: string[] = [];
  const read = vi.fn(async () => ({ id: "o1", status }) as never);
  const stop = watchOrder("o1", (order) => seen.push(order.status), read);
  return { seen, read, stop };
}

test("follows the stream and closes it once the order is finished", async () => {
  const { seen, read } = watch();
  const source = FakeSource.all[0];
  expect(source.url).toBe("/api/orders/o1/events");

  source.send("PLACED");
  source.send("DELIVERED");

  expect(seen).toEqual(["PLACED", "DELIVERED"]);
  expect(source.readyState).toBe(FakeSource.CLOSED);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).not.toHaveBeenCalled();
});

test("polls every five seconds while the stream is down, and stops when it returns", async () => {
  const { read } = watch();
  const source = FakeSource.all[0];

  // Repeated errors must not start a second round of polling.
  source.onerror?.();
  source.onerror?.();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(read).toHaveBeenCalledTimes(2);

  source.onopen?.();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(FakeSource.all).toHaveLength(1);
});

test("opens one new stream after the browser gives up on the old one", async () => {
  watch();
  const first = FakeSource.all[0];
  first.close();
  first.onerror?.();

  await vi.advanceTimersByTimeAsync(5000);
  expect(FakeSource.all).toHaveLength(2);
});

test("a finished order found by polling stops everything", async () => {
  const { seen, read } = watch("CANCELLED");
  FakeSource.all[0].onerror?.();

  await vi.advanceTimersByTimeAsync(30_000);

  expect(seen).toEqual(["CANCELLED"]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(FakeSource.all[0].readyState).toBe(FakeSource.CLOSED);
});

test("stopping leaves no stream and no timer", async () => {
  const { read, stop } = watch();
  FakeSource.all[0].onerror?.();
  stop();

  await vi.advanceTimersByTimeAsync(30_000);

  expect(read).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  expect(FakeSource.all[0].readyState).toBe(FakeSource.CLOSED);
});
