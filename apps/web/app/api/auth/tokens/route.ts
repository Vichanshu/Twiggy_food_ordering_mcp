import { apiError, route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { newToken } from "@/lib/auth/tokens";
import { getDb } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";

export const POST = route(async (request) => {
  const { userId, tokenId } = await requireSession(request);
  rateLimit(`tokens:${userId}`, 10, 60);

  const { token, row } = newToken("mcp");
  await getDb().$transaction(async (tx) => {
    // Writing to the session row locks it, so a logout either happens first and
    // is seen here, or waits until this token is saved and can be revoked.
    const { count } = await tx.authToken.updateMany({
      where: { id: tokenId, revoked_at: null },
      data: { revoked_at: null },
    });
    if (count === 0) throw apiError("unauthorized", "Sign in or send a valid token");
    await tx.authToken.create({ data: { user_id: userId, ...row } });
  });
  // The only time the token is visible.
  return Response.json({ token }, { status: 201 });
});
