// The browser side of an order's event stream, with polling while it is down.
import type { z } from "zod";
import type { orderResponse } from "@/lib/contracts/orders";
import { isFinal } from "@/lib/rules/order-status";

type Order = z.infer<typeof orderResponse>;

const POLL_MS = 5000;

/**
 * Calls `onOrder` with the order until it is delivered or cancelled. Returns a
 * function that closes the stream and stops the polling.
 */
export function watchOrder(
  id: string,
  onOrder: (order: Order) => void,
  read: (path: string) => Promise<Order>,
): () => void {
  const path = `/api/orders/${encodeURIComponent(id)}`;
  let source: EventSource | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  function stop() {
    stopped = true;
    source?.close();
    stopPolling();
  }

  function take(order: Order) {
    if (stopped) return;
    onOrder(order);
    // Closed here, or the browser would reconnect to a finished stream.
    if (isFinal(order.status)) stop();
  }

  function stopPolling() {
    clearTimeout(timer);
    timer = undefined;
  }

  function connect() {
    source = new EventSource(`${path}/events`);
    source.onopen = stopPolling;
    source.onmessage = (event) => take(JSON.parse(event.data));
    // Also fires when the server ends a stream. The browser reconnects, usually
    // before the first poll is due.
    source.onerror = () => {
      if (!stopped && timer === undefined) timer = setTimeout(poll, POLL_MS);
    };
  }

  // One timer at a time, set again only after the answer, so polls never overlap.
  async function poll() {
    try {
      take(await read(path));
    } catch {
      // The next poll tries again.
    }
    // Stopped, or the stream came back while we were asking.
    if (stopped || timer === undefined) return;
    timer = setTimeout(poll, POLL_MS);
    // The browser gives up after a refused request, so ask again ourselves.
    if (source?.readyState === EventSource.CLOSED) connect();
  }

  connect();
  return stop;
}
