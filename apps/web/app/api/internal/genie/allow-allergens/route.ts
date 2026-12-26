import { readBody, route } from "@/lib/api";
import { requireGenieService } from "@/lib/auth/request";
import { allowAllergensBody } from "@/lib/contracts/chat";
import { allowAllergens } from "@/lib/profile";

// The agent calls this only after its code has read the user's yes.
export const POST = route(async (request) => {
  const { userId, conversationId } = await requireGenieService(request);
  const { allergens, exclude_allergens } = await readBody(request, allowAllergensBody);
  return Response.json(
    await allowAllergens(userId, conversationId!, allergens, exclude_allergens),
  );
});
