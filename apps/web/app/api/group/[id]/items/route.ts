import { readBody, route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { groupItemBody } from "@/lib/contracts/group";
import { setGroupItem } from "@/lib/group";

type Context = { params: Promise<{ id: string }> };

export const POST = route(async (request, { params }: Context) => {
  const { userId } = await requireSession(request);
  const body = await readBody(request, groupItemBody);
  return Response.json(await setGroupItem(userId, (await params).id, body));
});
