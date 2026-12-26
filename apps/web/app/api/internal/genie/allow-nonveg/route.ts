import { route } from "@/lib/api";
import { requireGenieService } from "@/lib/auth/request";
import { allowNonveg } from "@/lib/profile";

// The agent calls this only after its code has read the user's yes.
export const POST = route(async (request) => {
  const { userId, conversationId } = await requireGenieService(request);
  await allowNonveg(userId, conversationId!);
  return Response.json({ allow_nonveg: true });
});
