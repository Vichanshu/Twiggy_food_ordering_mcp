import { route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { getDb } from "@/lib/db";

export const POST = route(async (request) => {
  const { userId, tokenId } = await requireSession(request);
  await getDb().$transaction(async (tx) => {
    // The same row lock that creating a token takes, so a creation in progress
    // is saved first and revoked here.
    await tx.authToken.updateMany({ where: { id: tokenId }, data: { id: tokenId } });
    await tx.authToken.updateMany({
      where: { user_id: userId, channel: "mcp", revoked_at: null },
      data: { revoked_at: new Date() },
    });
  });
  return Response.json({ status: "ok" });
});
