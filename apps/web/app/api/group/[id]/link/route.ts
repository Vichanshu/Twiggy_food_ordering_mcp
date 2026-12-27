import { route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { newLink } from "@/lib/group";

type Context = { params: Promise<{ id: string }> };

export const POST = route(async (request, { params }: Context) => {
  const { userId } = await requireSession(request);
  return Response.json(await newLink(userId, (await params).id));
});
