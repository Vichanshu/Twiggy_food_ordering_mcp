import { useEffect, useRef } from "react";
import { Cart, type CartData } from "@/components/cart";
import { CloseIcon } from "@/components/icons";
import { ShareCart } from "@/components/share-cart";

// Below this width the cart lies over the chat.
export const WIDE_SCREEN = "(min-width: 1024px)";

/**
 * Beside the chat on a wide screen, pushing it left. Over it on a phone. It stays
 * open until the cross is pressed.
 */
export function CartPanel({
  cart,
  open,
  onClose,
}: {
  cart: CartData | null;
  open: boolean;
  onClose: () => void;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);

  // Over the chat, the keyboard must not stay in a box that is now hidden behind it.
  useEffect(() => {
    if (!open || window.matchMedia(WIDE_SCREEN).matches) return;
    const previous = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    return () => previous?.focus();
  }, [open]);

  return (
    <aside
      aria-label="Cart"
      // Hidden from the keyboard and screen readers while closed.
      inert={!open}
      className={`fixed inset-y-0 right-0 z-20 w-[85vw] max-w-sm overflow-hidden border-l border-foreground/10 bg-surface transition-all duration-300 lg:static lg:z-auto lg:max-w-none lg:translate-x-0 ${
        open ? "translate-x-0 shadow-xl lg:w-88 lg:shadow-none" : "translate-x-full lg:w-0 lg:border-l-0"
      }`}
    >
      {/* A fixed width, so the text does not rewrap while the panel slides. */}
      <div className="flex h-full w-[85vw] max-w-sm flex-col lg:w-88 lg:max-w-none">
        <header className="flex items-center justify-between px-5 py-3">
          <h2 className="font-semibold">Your cart</h2>
          <button
            ref={closeButton}
            type="button"
            className="icon-button"
            aria-label="Close cart"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-5 pb-5">
          <Cart cart={cart} />
          <ShareCart open={open} hasItems={(cart?.items.length ?? 0) > 0} />
        </div>
      </div>
    </aside>
  );
}
