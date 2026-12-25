import { readBody, route } from "@/lib/api";
import { requireGenieService } from "@/lib/auth/request";
import { approveBody } from "@/lib/contracts/orders";
import { approveOrder } from "@/lib/orders";

export const POST = route(async (request) => {
  const identity = await requireGenieService(request);
  const body = await readBody(request, approveBody);
  return Response.json(await approveOrder(identity, body), { status: 201 });
});
