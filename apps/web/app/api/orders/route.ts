import { readBody, route } from "@/lib/api";
import { requireToken } from "@/lib/auth/request";
import { placeOrderBody } from "@/lib/contracts/orders";
import { placeOrder } from "@/lib/orders";

export const POST = route(async (request) => {
  const identity = await requireToken(request);
  const { confirmation_id } = await readBody(request, placeOrderBody);
  return Response.json(await placeOrder(identity, confirmation_id), { status: 201 });
});
