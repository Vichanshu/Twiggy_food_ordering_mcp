"use client";

import Link from "next/link";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { CartData } from "@/components/cart";
import { CartPanel, WIDE_SCREEN } from "@/components/cart-panel";
import { CitySelect } from "@/components/city-select";
import { CartIcon, MicIcon, SendIcon } from "@/components/icons";
import { hush, listen, speaker, unlockSpeech } from "@/lib/voice";
import { ActiveOrders } from "@/components/orders";
import { Suggestions } from "@/components/suggestions";
import {
  applyEvent,
  asksAboutCart,
  hasNewItems,
  isOutdated,
  type Item,
  type Question,
  readEvents,
} from "@/lib/chat-view";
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
  const [cartOpen, setCartOpen] = useState(false);
  // Voice mode: listen, send, read the reply aloud, listen again.
  const [talking, setTalking] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [writing, setWriting] = useState(false);
  // Raised to listen again when a recording held no words.
  const [round, setRound] = useState(0);
  const [cityRound, setCityRound] = useState(0);
  // The history has been read, so an empty screen really is a new chat.
  const [ready, setReady] = useState(false);
  const cartVersion = useRef<number>(undefined);
  const cartItems = useRef<CartData["items"]>(undefined);
  // Set at once, so two quick presses cannot both send.
  const sending = useRef(false);
  const bottom = useRef<HTMLDivElement>(null);

  // A slow answer or a late event must not replace a newer cart.
  const takeCart = useCallback((next: CartData) => {
    const before = cartVersion.current;
    if (before !== undefined && next.version < before) return;
    cartVersion.current = next.version;
    // A phone's cart would cover the chat, so there it does not open by itself.
    const added = hasNewItems(cartItems.current, next.items);
    cartItems.current = next.items;
    if (added && window.matchMedia(WIDE_SCREEN).matches) setCartOpen(true);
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
      setReady(true);
      // Left while Genie was answering: the reply may still be coming, or be lost.
      if (detail.messages.at(-1)?.role === "user") {
        setProblem("Your last message has no reply yet. Reload the chat to check.");
      }
    } catch (error) {
      setProblem(message(error));
      setReady(true);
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

  useEffect(() => hush, []);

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
    endVoice();
    try {
      const { id } = await api<{ id: string }>("/api/conversations", "POST");
      setChatId(id);
      setItems([]);
      setQuestion(null);
      setProblem("");
      // The first chat may have failed to load.
      setReady(true);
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
    if (asksAboutCart(said)) setCartOpen(true);
    let refused = false;
    hush();
    const voice = talking ? speaker() : null;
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
        if (event.type === "token") voice?.add(event.text);
        if (event.type === "consent_required" || event.type === "confirmation_required") {
          setQuestion(event);
          void refreshCart();
        }
        if (event.type === "cart") takeCart(event.cart);
        if (event.type === "tool_call" && event.name === "view_cart") setCartOpen(true);
        if (event.type === "error") {
          setProblem("Reload the chat to see where things stand.");
          setTalking(false);
        }
      });
      if (!finished) {
        setTalking(false);
        setProblem(
          "The reply stopped before it finished. Reload the chat to check. " +
            "If you were ordering, ask Genie to track your latest order before ordering again.",
        );
      }
    } catch (error) {
      setProblem(message(error));
      setTalking(false);
      // Refused before anything ran, so the question is still open.
      if (refused) setQuestion(asked);
    }
    clearTimeout(timer);
    sending.current = false;
    // The microphone stays closed until the reply has been said, or it would hear itself.
    if (voice) {
      setSpeaking(true);
      // An interrupted reply must not mark a newer one as finished.
      void voice.finish().then((whole) => whole && setSpeaking(false));
    }
    setBusy(false);
    // Not awaited: a slow cart must not keep the screen locked.
    void refreshCart();
    return !refused;
  }

  function endVoice() {
    hush();
    setTalking(false);
    setSpeaking(false);
  }

  function startVoice() {
    unlockSpeech();
    setProblem("");
    setTalking(true);
  }

  // The latest of each, however long ago the listening began.
  const heard = useEffectEvent((text: string) => {
    const answering = question ? { question_id: question.question_id } : {};
    void send({ message: text, ...answering }, text);
  });
  const stopVoice = useEffectEvent((why: string) => {
    setProblem(why);
    setTalking(false);
  });

  // Listens whenever voice mode is on and Genie has nothing more to say. Leaving
  // voice mode, pressing a button or changing chat throws the recording away.
  useEffect(() => {
    if (!talking || busy || speaking || !chatId) return;
    let cancelled = false;
    let discard = () => {};

    async function transcribe(wav: ArrayBuffer) {
      setWriting(true);
      try {
        const response = await fetch("/api/voice", {
          method: "POST",
          headers: { "Content-Type": "audio/wav" },
          body: wav,
        });
        if (!response.ok) throw await failure(response);
        const { text } = (await response.json()) as { text: string };
        if (cancelled) return;
        if (text) heard(text.slice(0, 2000));
        else setRound((n) => n + 1);
      } catch (error) {
        if (!cancelled) stopVoice(message(error));
      } finally {
        setWriting(false);
      }
    }

    listen(
      (wav) => {
        if (wav) void transcribe(wav);
        else stopVoice("I didn't hear anything. Tap the microphone to talk again.");
      },
      () => stopVoice("Could not use that recording. Please type instead."),
    ).then(
      (stop) => {
        if (cancelled) stop();
        else discard = stop;
      },
      () => stopVoice("The microphone could not be used. Allow it in your browser, or type instead."),
    );
    return () => {
      cancelled = true;
      discard();
    };
  }, [talking, busy, speaking, chatId, round]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (talking) return;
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
  // A new chat starts with the message box in the middle of the screen.
  const fresh = ready && items.length === 0 && !question && !problem && !busy;
  const count = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;

  return (
    <div className="flex h-dvh w-full overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-2 px-3 py-3 sm:px-4">
          <div className="flex flex-col items-start">
            <h1 className="text-base font-semibold tracking-tight whitespace-nowrap sm:text-lg">
              Twiggy <span className="text-orange-600">Genie</span>
            </h1>
            <CitySelect
              disabled={busy}
              // Nothing is sent meanwhile: a late answer would take away a newer question.
              onSaving={(saving) => {
                sending.current = saving;
              }}
              onChange={() => {
                // A changed profile voids any order waiting for a yes.
                setQuestion(null);
                endVoice();
                void refreshCart();
                setCityRound((n) => n + 1);
              }}
            />
          </div>
          <nav className="flex items-center gap-0.5 text-sm">
            <button type="button" className="nav-link" onClick={newChat} disabled={busy}>
              New chat
            </button>
            <Link className="nav-link" href="/orders">
              Orders
            </Link>
            <Link className="nav-link" href="/profile">
              Profile
            </Link>
            <button
              type="button"
              className="icon-button relative"
              aria-label={`Cart, ${count} items`}
              aria-expanded={cartOpen}
              onClick={() => setCartOpen((open) => !open)}
            >
              <CartIcon />
              {count > 0 && (
                <span className="absolute -top-1 -right-1 min-w-4 rounded-full bg-orange-600 px-1 text-[10px] leading-4 font-semibold text-white">
                  {count}
                </span>
              )}
            </button>
          </nav>
        </header>

        <main className={`flex min-h-0 flex-1 flex-col ${fresh ? "overflow-y-auto" : ""}`}>
          {/* Auto margins centre a new chat, and still let a short screen scroll to all of it. */}
          <div className={fresh ? "my-auto pb-24" : "flex min-h-0 flex-1 flex-col"}>
            <ActiveOrders />
            <div
              className={fresh ? "px-4 pb-6 text-center" : "flex-1 overflow-y-auto px-4 py-4"}
              aria-live="polite"
            >
              {!ready && !problem ? (
                <Opening />
              ) : fresh ? (
                <p className="text-2xl font-semibold tracking-tight sm:text-3xl">
                  What would you like to eat?
                </p>
              ) : (
                <div className="mx-auto max-w-3xl space-y-4">
                  {items.map((item, index) => (
                    <Entry key={index} item={item} />
                  ))}

                  {question && (
                    <div className="card flex flex-wrap items-center gap-2 p-4">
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
                  {busy && <p className="animate-pulse text-sm opacity-70">Genie is working…</p>}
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
              )}
            </div>

            {/* Always the same element, so typing keeps its focus when the chat starts. */}
            <form onSubmit={submit} className="px-4 pb-3">
              <div className="mx-auto flex max-w-3xl items-center gap-2 rounded-full border border-foreground/15 bg-surface py-1.5 pr-1.5 pl-5 shadow-sm focus-within:border-orange-600">
                {talking ? (
                  <p className="min-w-0 flex-1 py-1.5 text-base" role="status">
                    {speaking
                      ? "Genie is speaking…"
                      : busy
                        ? "Genie is thinking…"
                        : writing
                          ? "Writing down what you said…"
                          : "Listening… just talk, and pause when you are done"}
                  </p>
                ) : (
                  <input
                    className="min-w-0 flex-1 bg-transparent py-1.5 text-base outline-none"
                    aria-label="Message"
                    placeholder="Message Genie"
                    maxLength={2000}
                    value={input}
                    onChange={(event) => setInput(event.target.value)}
                  />
                )}
                {talking && speaking && (
                  <button
                    type="button"
                    className="button rounded-full"
                    onClick={() => {
                      hush();
                      setSpeaking(false);
                    }}
                  >
                    Interrupt
                  </button>
                )}
                <button
                  type="button"
                  aria-label={talking ? "End voice mode" : "Start voice mode"}
                  aria-pressed={talking}
                  className={`icon-button shrink-0 ${talking ? "animate-pulse text-red-600" : ""}`}
                  disabled={!talking && (busy || !chatId)}
                  onClick={talking ? endVoice : startVoice}
                >
                  <MicIcon />
                </button>
                <button
                  type="submit"
                  aria-label="Send"
                  className="grid size-9 shrink-0 cursor-pointer place-items-center rounded-full bg-orange-600 text-white disabled:cursor-not-allowed disabled:opacity-40"
                  disabled={talking || busy || !chatId || !input.trim()}
                >
                  <SendIcon />
                </button>
              </div>
            </form>

            {fresh && (
              <Suggestions
                // Asked for again when the city changes.
                key={cityRound}
                disabled={!chatId}
                onPick={(text) => void send({ message: text }, text)}
              />
            )}
          </div>
        </main>
      </div>

      <CartPanel cart={cart} open={cartOpen} onClose={() => setCartOpen(false)} />
    </div>
  );
}

/** While the chat is being fetched. */
function Opening() {
  return (
    <div role="status" className="flex h-full flex-col items-center justify-center gap-4">
      <p className="text-3xl font-semibold tracking-tight">
        Twiggy <span className="text-orange-600">Genie</span>
      </p>
      <div className="flex gap-1.5" aria-hidden="true">
        {["[animation-delay:-300ms]", "[animation-delay:-150ms]", ""].map((delay) => (
          <span
            key={delay}
            className={`size-2.5 rounded-full bg-orange-600 motion-safe:animate-bounce ${delay}`}
          />
        ))}
      </div>
      <p className="text-sm opacity-70">Setting your table…</p>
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
