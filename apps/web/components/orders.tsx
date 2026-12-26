"use client";

import { useCallback, useEffect, useState } from "react";
import type { z } from "zod";
import { api } from "@/lib/client";
import type { orderListResponse, orderResponse } from "@/lib/contracts/orders";
import { watchOrder } from "@/lib/order-watch";
import { isFinal } from "@/lib/rules/order-status";

export type Order = z.infer<typeof orderResponse>;
export type OrderPage = z.infer<typeof orderListResponse>;

// Finds orders placed from another MCP client.
const LIST_POLL_MS = 5000;
// Each stream holds a connection, and a browser allows few of them over HTTP/1.1.
export const MAX_STREAMS = 3;

const STATUS_NAMES: Record<Order["status"], string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};

export function OrderCard({ order, live }: { order: Order; live: boolean }) {
  const [watched, setWatched] = useState(order);
  const watching = live && !isFinal(order.status);

  useEffect(() => {
    if (!watching) return;
    return watchOrder(order.id, setWatched, (path) => api<Order>(path));
  }, [order.id, watching]);

  const shown = watching ? watched : order;
  return (
    <div className="rounded-lg border border-foreground/15 px-3 py-2 text-sm">
      <p className="flex justify-between gap-3">
        <span className="font-medium">
          {shown.restaurant.name} · ₹{shown.total}
        </span>
        <span>{STATUS_NAMES[shown.status]}</span>
      </p>
      <p className="opacity-70">
        {shown.items.map((item) => `${item.quantity} × ${item.name}`).join(", ")}
      </p>
    </div>
  );
}

/** Orders on their way, and those that finished while this page was open. */
export function ActiveOrders() {
  const [orders, setOrders] = useState<Order[]>([]);

  const refresh = useCallback(async () => {
    try {
      const latest = (await api<OrderPage>("/api/orders?limit=10")).orders;
      setOrders((current) =>
        latest.filter(
          (order) => !isFinal(order.status) || current.some(({ id }) => id === order.id),
        ),
      );
    } catch {
      // The next poll tries again.
    }
  }, []);

  useEffect(() => {
    const start = setTimeout(refresh);
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, LIST_POLL_MS);
    window.addEventListener("focus", refresh);
    return () => {
      clearTimeout(start);
      clearInterval(poll);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);

  if (orders.length === 0) return null;
  return (
    <section
      aria-label="Your orders"
      aria-live="polite"
      className="max-h-40 space-y-2 overflow-y-auto border-b border-foreground/15 p-3"
    >
      {orders.map((order, index) => (
        <OrderCard key={order.id} order={order} live={index < MAX_STREAMS} />
      ))}
    </section>
  );
}
