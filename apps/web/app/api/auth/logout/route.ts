import { route } from "@/lib/api";
import { clearedSessionCookie, requireSession } from "@/lib/auth/request";
import { getDb } from "@/lib/db";

export const POST = route(async (request) => {
  const { tokenId } = await requireSession(request);
  await getDb().authToken.update({ where: { id: tokenId }, data: { revoked_at: new Date() } });
  return Response.json({ status: "ok" }, { headers: { "Set-Cookie": clearedSessionCookie } });
});
