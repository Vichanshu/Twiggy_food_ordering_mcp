import { route } from "@/lib/api";
import { requireGenieService } from "@/lib/auth/request";

// Tells the agent whose chat its token is for, so it can refuse any other.
export const GET = route(async (request) => {
  const { userId, conversationId } = await requireGenieService(request);
  return Response.json({ user: { id: userId }, conversation_id: conversationId });
});
