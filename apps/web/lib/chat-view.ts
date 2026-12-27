// What the chat screen shows, built from the events of /api/chat.
import type { z } from "zod";
import type { chatEvent, conversationDetailResponse } from "@/lib/contracts/chat";

export type ChatEvent = z.infer<typeof chatEvent>;
export type Question = NonNullable<z.infer<typeof conversationDetailResponse>["pending"]>;

export type Item =
  | { kind: "user" | "genie" | "error"; text: string }
  | { kind: "tool"; id: string; name: string; ok?: boolean; summary?: string };

export function applyEvent(items: Item[], event: ChatEvent): Item[] {
  if (event.type === "token") {
    const last = items.at(-1);
    if (last?.kind !== "genie") return [...items, { kind: "genie", text: event.text }];
    return [...items.slice(0, -1), { kind: "genie", text: last.text + event.text }];
  }
  if (event.type === "tool_call") {
    return [...items, { kind: "tool", id: event.id, name: event.name }];
  }
  if (event.type === "tool_result") {
    return items.map((item) =>
      item.kind === "tool" && item.id === event.id
        ? { ...item, ok: event.ok, summary: event.summary }
        : item,
    );
  }
  if (event.type === "error") return [...items, { kind: "error", text: event.error.message }];
  return items;
}

/** Whether a message is about the cart, so the cart is shown. */
export function asksAboutCart(text: string) {
  return /\b(cart|basket)\b/i.test(text);
}

type Line = { dish_id: string; quantity: number };

/**
 * Whether something was just put in the cart. `before` is what it held when last
 * seen, or undefined on the first load. Removing something does not count.
 */
export function hasNewItems(before: Line[] | undefined, items: Line[]) {
  return items.some((item) => {
    const had = before?.find((line) => line.dish_id === item.dish_id);
    return item.quantity > (had?.quantity ?? 0);
  });
}

/** A button for this question would now be refused, so it is not offered. */
export function isOutdated(question: Question, cartVersion: number | undefined, now: number) {
  const asked = question.type === "consent_required" ? question : question.summary;
  if (Date.parse(asked.expires_at) <= now) return true;
  return cartVersion !== undefined && cartVersion !== asked.cart_version;
}

// No event for this long means the stream has stalled. The agent's own retries
// of a slow model finish within this.
const STALL_MS = 90_000;

/** Reads server-sent events. False if the stream stalled or ended before "done". */
export async function readEvents(
  stream: ReadableStream<Uint8Array>,
  onEvent: (event: ChatEvent) => void,
  stallMs = STALL_MS,
): Promise<boolean> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    while (true) {
      const stalled = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("stalled")), stallMs);
      });
      const chunk = await Promise.race([reader.read(), stalled]);
      clearTimeout(timer);
      if (chunk.done) return done;
      buffer += decoder.decode(chunk.value, { stream: true });
      const blocks = buffer.split("\n\n");
      // The last piece may be half an event.
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        if (!block.startsWith("data: ")) continue;
        const event: ChatEvent = JSON.parse(block.slice(6));
        if (event.type === "done") done = true;
        else onEvent(event);
      }
    }
  } catch {
    void reader.cancel().catch(() => {});
    return done;
  } finally {
    clearTimeout(timer);
  }
}
