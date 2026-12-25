import { readBody, route } from "@/lib/api";
import { requireToken } from "@/lib/auth/request";
import { previewBody } from "@/lib/contracts/orders";
import { previewOrder } from "@/lib/orders";

export const POST = route(async (request) => {
  const identity = await requireToken(request);
  const body = await readBody(request, previewBody);
  return Response.json(await previewOrder(identity, body));
});
