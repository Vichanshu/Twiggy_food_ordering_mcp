import { readBody, route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { joinBody } from "@/lib/contracts/group";
import { joinGroup } from "@/lib/group";
import { rateLimit } from "@/lib/rate-limit";

export const POST = route(async (request) => {
  const { userId } = await requireSession(request);
  rateLimit(`join:${userId}`, 10, 1);
  const { token } = await readBody(request, joinBody);
  return Response.json(await joinGroup(userId, token));
});
