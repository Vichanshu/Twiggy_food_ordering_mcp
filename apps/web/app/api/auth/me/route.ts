import { route } from "@/lib/api";
import { requireUser } from "@/lib/auth/request";
import { getDb } from "@/lib/db";

export const GET = route(async (request) => {
  const { userId, channel } = await requireUser(request);
  const user = await getDb().user.findUniqueOrThrow({
    where: { id: userId },
    select: { id: true, email: true, name: true },
  });
  return Response.json({ user, channel });
});
