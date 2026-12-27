import { route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { endGroup, viewGroup } from "@/lib/group";

type Context = { params: Promise<{ id: string }> };

export const GET = route(async (request, { params }: Context) => {
  const { userId } = await requireSession(request);
  return Response.json(await viewGroup(userId, (await params).id));
});

export const DELETE = route(async (request, { params }: Context) => {
  const { userId } = await requireSession(request);
  return Response.json(await endGroup(userId, (await params).id));
});
