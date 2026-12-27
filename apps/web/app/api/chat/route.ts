import { readBody, route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { chatBody } from "@/lib/contracts/chat";
import { getDb } from "@/lib/db";
import { callGenie, findConversation } from "@/lib/genie";
import { checkButton } from "@/lib/questions";
import { rateLimit } from "@/lib/rate-limit";

export const POST = route(async (request) => {
  const { userId } = await requireSession(request);
  const body = await readBody(request, chatBody);
  rateLimit(`chat:${userId}`, 20, 1);
  const conversation = await findConversation(userId, body.conversation_id);
  if ("message" in body) {
    // The first message names the chat.
    await getDb().conversation.updateMany({
      where: { id: conversation.id, title: null },
      // A pasted token is not copied into the title.
      data: { title: body.message.replace(/tw_[\w-]{20,}/g, "[token removed]").slice(0, 60) },
    });
  } else {
    await checkButton(userId, conversation.id, body.question_id, body.action);
  }
  const reply = await callGenie(conversation, "/agent/chat", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "X-Request-Id": request.headers.get("x-request-id") ?? "" },
  });
  // Passed on as it arrives.
  return new Response(reply.body, { headers: { "Content-Type": "text/event-stream" } });
});
