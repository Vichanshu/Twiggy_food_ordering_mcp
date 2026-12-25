import { readBody, readQuery, route } from "@/lib/api";
import { requireToken, requireUser } from "@/lib/auth/request";
import { orderPageQuery, placeOrderBody } from "@/lib/contracts/orders";
import { listOrders, placeOrder } from "@/lib/orders";

export const POST = route(async (request) => {
  const identity = await requireToken(request);
  const { confirmation_id } = await readBody(request, placeOrderBody);
  return Response.json(await placeOrder(identity, confirmation_id), { status: 201 });
});

export const GET = route(async (request) => {
  const { userId } = await requireUser(request);
  const query = readQuery(request, orderPageQuery);
  return Response.json(await listOrders(userId, query));
});
