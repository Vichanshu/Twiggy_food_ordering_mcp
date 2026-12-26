"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { MAX_STREAMS, OrderCard, type OrderPage } from "@/components/orders";
import { api, message } from "@/lib/client";

export default function Orders() {
  const [page, setPage] = useState(1);
  const [loaded, setLoaded] = useState<OrderPage | null>(null);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    // An answer for a page the user has since left is ignored.
    let current = true;
    api<OrderPage>(`/api/orders?page=${page}&limit=10`)
      .then((answer) => {
        if (!current) return;
        setLoaded(answer);
        setProblem("");
      })
      .catch((error) => {
        if (current) setProblem(message(error));
      });
    return () => {
      current = false;
    };
  }, [page]);

  return (
    <main className="mx-auto w-full max-w-2xl space-y-3 p-4">
      <header className="flex items-center justify-between gap-3">
        <h1 className="text-lg font-semibold">Your orders</h1>
        <Link className="button" href="/">
          Back to chat
        </Link>
      </header>

      {problem && (
        <p role="alert" className="text-sm text-red-600">
          {problem}
        </p>
      )}
      {!loaded && !problem && <p className="text-sm opacity-70">Loading…</p>}
      {loaded?.total === 0 && <p className="opacity-70">No orders yet.</p>}
      {loaded?.orders.map((order, index) => (
        <div key={order.id}>
          <p className="mb-1 text-xs opacity-70">{new Date(order.placed_at).toLocaleString()}</p>
          <OrderCard order={order} live={index < MAX_STREAMS} />
        </div>
      ))}

      {loaded && (page > 1 || loaded.has_more) && (
        <nav className="flex items-center justify-between text-sm">
          <button
            type="button"
            className="button"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            Newer
          </button>
          <span>Page {loaded.page}</span>
          <button
            type="button"
            className="button"
            disabled={!loaded.has_more}
            onClick={() => setPage(page + 1)}
          >
            Older
          </button>
        </nav>
      )}
    </main>
  );
}
