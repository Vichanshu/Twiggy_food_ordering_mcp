import type { z } from "zod";
import type { cartResponse } from "@/lib/contracts/orders";

export type CartData = z.infer<typeof cartResponse>;

export function Cart({ cart }: { cart: CartData | null }) {
  if (!cart) return <p className="text-sm opacity-70">Loading cart…</p>;
  if (cart.items.length === 0) return <p className="text-sm opacity-70">Your cart is empty.</p>;
  return (
    <div className="space-y-3 text-sm">
      <p className="font-medium">{cart.restaurant?.name}</p>
      <ul className="space-y-2">
        {cart.items.map((item) => (
          <li key={item.dish_id} className="flex justify-between gap-3">
            <span>
              {item.quantity} × {item.name}
              {item.allergens.length > 0 && (
                <span className="block text-xs opacity-70">
                  Contains {item.allergens.join(", ")}
                </span>
              )}
            </span>
            <span className="shrink-0">₹{item.line_total}</span>
          </li>
        ))}
      </ul>
      <p className="flex justify-between border-t border-foreground/15 pt-2 font-semibold">
        <span>Total</span>
        <span>₹{cart.total}</span>
      </p>
      {cart.eta_minutes !== null && (
        <p className="opacity-70">Delivery in about {cart.eta_minutes} minutes</p>
      )}
    </div>
  );
}
