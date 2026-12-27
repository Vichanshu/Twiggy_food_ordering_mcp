import { readBody, route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { groupPreviewBody } from "@/lib/contracts/group";
import { previewGroup } from "@/lib/group";

type Context = { params: Promise<{ id: string }> };

export const POST = route(async (request, { params }: Context) => {
  const { userId } = await requireSession(request);
  const body = await readBody(request, groupPreviewBody);
  return Response.json(await previewGroup(userId, (await params).id, body));
});
