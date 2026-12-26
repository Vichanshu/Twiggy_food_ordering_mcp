// The server side of GET /api/orders/{id}/events. The format is in docs/API.md.
import { setTimeout as sleep } from "node:timers/promises";
import type { z } from "zod";
import type { orderResponse } from "@/lib/contracts/orders";
import { isFinal } from "@/lib/rules/order-status";

export type Order = z.infer<typeof orderResponse>;

const TICK_MS = 3000;
// The browser reconnects. This stays within a serverless time limit.
const LIFETIME_MS = 50_000;
// How long the browser waits before reconnecting.
const RETRY_MS = 1000;

/**
 * Sends the order at once, then again each time its status changes. `read` looks
 * it up afresh, so a cancellation from any client is seen.
 */
export function orderEvents(
  first: Order,
  read: () => Promise<Order>,
  request: AbortSignal,
  { tickMs = TICK_MS, lifetimeMs = LIFETIME_MS } = {},
): ReadableStream<Uint8Array> {
  const cancelled = new AbortController();
  // Either way the browser has left, and the timer must stop.
  const gone = AbortSignal.any([request, cancelled.signal]);
  const encoder = new TextEncoder();

  return new ReadableStream({
    async start(controller) {
      const write = (text: string) => controller.enqueue(encoder.encode(text));
      const end = Date.now() + lifetimeMs;
      let order = first;
      let sent = "";
      try {
        write(`retry: ${RETRY_MS}\n\n`);
        while (!gone.aborted) {
          // A comment keeps proxies from closing a quiet connection.
          write(order.status === sent ? ": waiting\n\n" : `data: ${JSON.stringify(order)}\n\n`);
          sent = order.status;
          if (isFinal(order.status) || Date.now() >= end) break;
          await sleep(tickMs, undefined, { signal: gone });
          order = await read();
        }
      } catch {
        // The browser left, the session ended or the database failed. A browser
        // that is still there reconnects and is told why.
      }
      if (!cancelled.signal.aborted) controller.close();
    },
    cancel() {
      cancelled.abort();
    },
  });
}
