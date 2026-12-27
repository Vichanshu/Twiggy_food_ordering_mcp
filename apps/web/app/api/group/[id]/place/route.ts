import { readBody, route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { groupPlaceBody } from "@/lib/contracts/group";
import { placeGroup } from "@/lib/group";

type Context = { params: Promise<{ id: string }> };

export const POST = route(async (request, { params }: Context) => {
  const { userId } = await requireSession(request);
  const { confirmation_id } = await readBody(request, groupPlaceBody);
  return Response.json(await placeGroup(userId, (await params).id, confirmation_id), {
    status: 201,
  });
});
