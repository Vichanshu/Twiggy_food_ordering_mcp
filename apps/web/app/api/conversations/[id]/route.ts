import { route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { callGenie, conversationView, findConversation } from "@/lib/genie";
import { pendingQuestion } from "@/lib/questions";

export const GET = route(async (request, { params }: { params: Promise<{ id: string }> }) => {
  const { userId } = await requireSession(request);
  const conversation = await findConversation(userId, (await params).id);
  // The messages live in the agent's memory, not in the web app's tables.
  const response = await callGenie(
    conversation,
    `/agent/conversations/${encodeURIComponent(conversation.id)}`,
    {
      signal: AbortSignal.timeout(30_000),
      headers: { "X-Request-Id": request.headers.get("x-request-id") ?? "" },
    },
  );
  const { messages } = await response.json();
  const pending = await pendingQuestion(userId, conversation.id);
  return Response.json({ ...conversationView(conversation), messages, pending });
});
