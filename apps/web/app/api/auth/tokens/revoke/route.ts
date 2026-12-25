import { route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { getDb } from "@/lib/db";

export const POST = route(async (request) => {
  const { userId } = await requireSession(request);
  await getDb().authToken.updateMany({
    where: { user_id: userId, channel: "mcp", revoked_at: null },
    data: { revoked_at: new Date() },
  });
  return Response.json({ status: "ok" });
});
