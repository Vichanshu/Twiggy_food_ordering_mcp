import { route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { newToken } from "@/lib/auth/tokens";
import { getDb } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";

export const POST = route(async (request) => {
  const { userId } = await requireSession(request);
  rateLimit(`tokens:${userId}`, 10, 60);

  const { token, row } = newToken("mcp");
  await getDb().authToken.create({ data: { user_id: userId, ...row } });
  // The only time the token is visible.
  return Response.json({ token }, { status: 201, headers: { "Cache-Control": "no-store" } });
});
