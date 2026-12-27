import { route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { groupMenu } from "@/lib/group";

type Context = { params: Promise<{ id: string }> };

export const GET = route(async (request, { params }: Context) => {
  const { userId } = await requireSession(request);
  return Response.json(await groupMenu(userId, (await params).id));
});
