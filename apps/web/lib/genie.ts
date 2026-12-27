// The web app's side of the Genie agent: chat ownership, its short-lived token
// and the calls to the Python service.
import { apiError } from "@/lib/api";
import { newToken } from "@/lib/auth/tokens";
import type { Conversation } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";

/** Another user's chat looks exactly like a missing one. */
export async function findConversation(userId: string, id: string): Promise<Conversation> {
  const conversation = await getDb().conversation.findFirst({ where: { id, user_id: userId } });
  if (!conversation) throw apiError("not_found", "No such conversation");
  return conversation;
}

export function conversationView({ id, title, created_at }: Conversation) {
  return { id, title, created_at: created_at.toISOString() };
}

/**
 * Calls the Python service for one chat the caller has already been checked to
 * own, with a new Genie token. The token and the key never reach the browser.
 */
export async function callGenie(
  { id, user_id }: Conversation,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const db = getDb();
  const { token, row } = newToken("genie", id);
  await db.authToken.deleteMany({
    where: { user_id, channel: "genie", expires_at: { lt: new Date() } },
  });
  await db.authToken.create({ data: { user_id, ...row } });

  const response = await fetch(`${process.env.AI_SERVICE_URL ?? "http://localhost:8000"}${path}`, {
    ...init,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-Service-Key": process.env.INTERNAL_SERVICE_KEY ?? "",
    },
  });
  if (response.ok) return response;
  if (response.status === 429) {
    throw apiError("rate_limited", "Still answering your last message. Try again in a moment.");
  }
  console.error(`genie: the agent service answered ${response.status}`);
  throw apiError("internal_error", "Genie is not available right now");
}
