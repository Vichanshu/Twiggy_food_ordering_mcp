import { route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { createGroup, currentGroup } from "@/lib/group";
import { rateLimit } from "@/lib/rate-limit";

// Every group endpoint takes a browser session only, so no MCP or Genie token can reach it.
export const GET = route(async (request) => {
  const { userId } = await requireSession(request);
  return Response.json(await currentGroup(userId));
});

export const POST = route(async (request) => {
  const { userId } = await requireSession(request);
  rateLimit(`group:${userId}`, 10, 1);
  return Response.json(await createGroup(userId), { status: 201 });
});
