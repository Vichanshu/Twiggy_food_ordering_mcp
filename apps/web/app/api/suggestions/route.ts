import { route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { rateLimit } from "@/lib/rate-limit";
import { suggestions } from "@/lib/suggestions";

export const GET = route(async (request) => {
  const { userId } = await requireSession(request);
  rateLimit(`suggestions:${userId}`, 30, 1);
  return Response.json(await suggestions(userId));
});
