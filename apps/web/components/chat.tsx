"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Cart, type CartData } from "@/components/cart";
import { ActiveOrders } from "@/components/orders";
import { applyEvent, isOutdated, type Item, type Question, readEvents } from "@/lib/chat-view";
import { api, failure, message } from "@/lib/client";

// Also picks up changes made by another MCP client, which shares this cart.
const CART_POLL_MS = 5000;
// How long to wait for a reply to start.
const START_MS = 90_000;

const TOOL_NAMES: Record<string, string> = {
  search_restaurants: "Searching restaurants",
  get_menu: "Reading the menu",
  add_to_cart: "Updating the cart",
  view_cart: "Checking the cart",
  preview_order: "Previewing the order",
  track_order: "Tracking the order",
  remember_preference: "Remembering a preference",
  ask_to_allow_nonveg: "Asking about non-veg food",
  ask_to_allow_allergens: "Asking about allergens",
  ask_to_cancel_order: "Checking the order to cancel",
};

type Detail = {
  messages: { role: "user" | "assistant"; content: string }[];
  pending: Question | null;
};

export function Chat() {
  const [chatId, setChatId] = useState<string | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [question, setQuestion] = useState<Question | null>(null);
  const [cart, setCart] = useState<CartData | null>(null);
  const [now, setNow] = useState(0);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState("");
  const [input, setInput] = useState("");
  // Set at once, so two quick presses cannot both send.
  const sending = useRef(false);
  const bottom = useRef<HTMLDivElement>(null);

  // A slow answer or a late event must not replace a newer cart.
  const takeCart = useCallback((next: CartData) => {
    setCart((current) => (current && next.version < current.version ? current : next));
  }, []);

  const refreshCart = useCallback(async () => {
    try {
      takeCart(await api<CartData>("/api/cart"));
    } catch {
      // The next poll tries again.
    }
    setNow(Date.now());
  }, [takeCart]);

  const show = useCallback(async (id: string) => {
    setBusy(true);
    setProblem("");
    try {
      const detail = await api<Detail>(`/api/conversations/${id}`);
      setItems(
        detail.messages.map(({ role, content }) => ({
          kind: role === "user" ? "user" : "genie",
          text: content,
        })),
      );
      setQuestion(detail.pending);
      // Left while Genie was answering: the reply may still be coming, or be lost.
      if (detail.messages.at(-1)?.role === "user") {
        setProblem("Your last message has no reply yet. Reload the chat to check.");
      }
    } catch (error) {
      setProblem(message(error));
    }
    setBusy(false);
  }, []);

  // One chat on screen: the newest, or a first one.
  const openLatest = useCallback(async () => {
    try {
      const { conversations } = await api<{ conversations: { id: string }[] }>("/api/conversations");
      const latest = conversations[0] ?? (await api<{ id: string }>("/api/conversations", "POST"));
      setChatId(latest.id);
      await show(latest.id);
    } catch (error) {
      setProblem(message(error));
      setBusy(false);
    }
  }, [show]);

  useEffect(() => {
    // Both only set state after a request has been answered.
    const start = setTimeout(() => {
      void openLatest();
      void refreshCart();
    });
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") void refreshCart();
    }, CART_POLL_MS);
    window.addEventListener("focus", refreshCart);
    return () => {
      clearTimeout(start);
      clearInterval(poll);
      window.removeEventListener("focus", refreshCart);
    };
  }, [openLatest, refreshCart]);

  // Disables the buttons the moment the question expires.
  useEffect(() => {
    if (!question) return;
    const asked = question.type === "consent_required" ? question : question.summary;
    const timer = setTimeout(() => setNow(Date.now()), Date.parse(asked.expires_at) - Date.now());
    return () => clearTimeout(timer);
  }, [question]);

  // In braces: newer browsers return a value here, which React would call as a cleanup.
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [items, question]);

  async function newChat() {
    // Nothing may be sent until the new chat exists, or it would go to the old one.
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      const { id } = await api<{ id: string }>("/api/conversations", "POST");
      setChatId(id);
      setItems([]);
      setQuestion(null);
      setProblem("");
    } catch (error) {
      setProblem(message(error));
    }
    sending.current = false;
    setBusy(false);
  }

  // Never sends anything again by itself: a repeat could order twice.
  // False only when the server refused the message, so it may be typed again.
  async function send(body: object, said: string) {
    if (!chatId || sending.current) return false;
    sending.current = true;
    setBusy(true);
    setProblem("");
    const asked = question;
    setQuestion(null);
    setItems((current) => [...current, { kind: "user", text: said }]);
    let refused = false;
    const start = new AbortController();
    const timer = setTimeout(() => start.abort(), START_MS);
    try {
      const response = await fetch("/api/chat", {
        signal: start.signal,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: chatId, ...body }),
      });
      // The stream has its own stall check from here.
      clearTimeout(timer);
      if (!response.ok || !response.body) {
        refused = true;
        throw await failure(response);
      }
      const finished = await readEvents(response.body, (event) => {
        setItems((current) => applyEvent(current, event));
        if (event.type === "consent_required" || event.type === "confirmation_required") {
          setQuestion(event);
          void refreshCart();
        }
        if (event.type === "cart") takeCart(event.cart);
        if (event.type === "error") setProblem("Reload the chat to see where things stand.");
      });
      if (!finished) {
        setProblem(
          "The reply stopped before it finished. Reload the chat to check. " +
            "If you were ordering, ask Genie to track your latest order before ordering again.",
        );
      }
    } catch (error) {
      setProblem(message(error));
      // Refused before anything ran, so the question is still open.
      if (refused) setQuestion(asked);
    }
    clearTimeout(timer);
    sending.current = false;
    setBusy(false);
    // Not awaited: a slow cart must not keep the screen locked.
    void refreshCart();
    return !refused;
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    setInput("");
    // Names the question on screen, so a late answer cannot take another one.
    const answering = question ? { question_id: question.question_id } : {};
    // Put back only if nothing new has been typed meanwhile.
    if (!(await send({ message: text, ...answering }, text))) setInput((now) => now || text);
  }

  // Labelled as the saved history will show it.
  function press(action: "consent" | "confirm" | "reject") {
    const said = action === "reject" ? "No" : "Confirm";
    if (question) void send({ action, question_id: question.question_id }, said);
  }

  const outdated = question !== null && isOutdated(question, cart?.version, now);

  return (
    <div className="mx-auto flex h-dvh w-full max-w-5xl flex-col">
      <header className="flex items-center justify-between gap-3 border-b border-foreground/15 px-4 py-3">
        <h1 className="text-lg font-semibold">Twiggy Genie</h1>
        <nav className="flex items-center gap-2 text-sm">
          <button type="button" className="button" onClick={newChat} disabled={busy}>
            New chat
          </button>
          <Link className="button" href="/orders">
            Orders
          </Link>
          <Link className="button" href="/profile">
            Profile
          </Link>
        </nav>
      </header>

      <details className="border-b border-foreground/15 px-4 py-2 lg:hidden">
        <summary className="cursor-pointer text-sm font-medium">
          Cart{cart && cart.items.length > 0 ? ` · ₹${cart.total}` : ""}
        </summary>
        <div className="max-h-48 overflow-y-auto pt-3">
          <Cart cart={cart} />
        </div>
      </details>

      <div className="flex min-h-0 flex-1">
        <main className="flex min-w-0 flex-1 flex-col">
          <ActiveOrders />
          <div className="flex-1 space-y-3 overflow-y-auto p-4" aria-live="polite">
            {items.length === 0 && !busy && (
              <p className="opacity-70">What would you like to eat?</p>
            )}
            {items.map((item, index) => (
              <Entry key={index} item={item} />
            ))}

            {question && (
              <div className="flex flex-wrap items-center gap-2">
                {/* Shown from the question itself, which may be newer than the text above. */}
                {question.type === "confirmation_required" && (
                  <p className="w-full text-sm">
                    {question.summary.restaurant.name}:{" "}
                    {question.summary.items
                      .map((item) => `${item.quantity} × ${item.name}`)
                      .join(", ")}
                  </p>
                )}
                <button
                  type="button"
                  className="button button-primary"
                  disabled={busy || outdated}
                  onClick={() =>
                    press(question.type === "consent_required" ? "consent" : "confirm")
                  }
                >
                  {question.type === "consent_required"
                    ? `Agree to ₹${question.total}`
                    : `Confirm order · ₹${question.summary.total}`}
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={busy || outdated}
                  onClick={() => press("reject")}
                >
                  Reject
                </button>
                {outdated && (
                  <p className="text-sm opacity-70">
                    Your cart changed or time ran out. Ask to order again.
                  </p>
                )}
              </div>
            )}
            {busy && <p className="text-sm opacity-70">Genie is working…</p>}
            {problem && (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-600">
                <p>{problem}</p>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => (chatId ? void show(chatId) : void openLatest())}
                >
                  Reload chat
                </button>
              </div>
            )}
            <div ref={bottom} />
          </div>

          <form onSubmit={submit} className="flex gap-2 border-t border-foreground/15 p-3">
            <input
              className="field min-w-0 flex-1"
              aria-label="Message"
              placeholder="Message Genie"
              maxLength={2000}
              value={input}
              onChange={(event) => setInput(event.target.value)}
            />
            <button type="submit" className="button button-primary" disabled={busy || !chatId}>
              Send
            </button>
          </form>
        </main>

        <aside className="hidden w-80 overflow-y-auto border-l border-foreground/15 p-4 lg:block">
          <h2 className="mb-3 font-semibold">Cart</h2>
          <Cart cart={cart} />
        </aside>
      </div>
    </div>
  );
}

function Entry({ item }: { item: Item }) {
  if (item.kind === "tool") {
    const mark = item.ok === undefined ? "…" : item.ok ? "✓" : "✕";
    return (
      <p className="text-xs opacity-70">
        {mark} {TOOL_NAMES[item.name] ?? item.name}
        {item.summary && item.summary !== "Done" ? ` — ${item.summary}` : ""}
      </p>
    );
  }
  if (item.kind === "error") return <p className="text-sm text-red-600">{item.text}</p>;
  const mine = item.kind === "user";
  return (
    <div className={mine ? "flex justify-end" : "flex"}>
      <p
        className={`max-w-[85%] rounded-2xl px-4 py-2 break-words whitespace-pre-wrap ${
          mine ? "bg-orange-600 text-white" : "bg-foreground/8"
        }`}
      >
        <Bold text={item.text} />
      </p>
    </div>
  );
}

// Only **bold** is formatted. Everything stays text, never HTML.
function Bold({ text }: { text: string }) {
  return text
    .split("**")
    .map((part, index) => (index % 2 ? <strong key={index}>{part}</strong> : part));
}
