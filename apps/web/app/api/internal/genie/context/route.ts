import { route } from "@/lib/api";
import { requireGenieService } from "@/lib/auth/request";
import { getDb } from "@/lib/db";

// Tells the agent whose chat its token is for, so it can refuse any other.
export const GET = route(async (request) => {
  const { userId, conversationId } = await requireGenieService(request);
  const chat = await getDb().conversation.findUniqueOrThrow({
    where: { id_user_id: { id: conversationId!, user_id: userId } },
  });
  return Response.json({
    user: { id: userId },
    conversation_id: conversationId,
    allow_nonveg: chat.allow_nonveg,
    allowed_allergens: chat.allowed_allergens,
  });
});
