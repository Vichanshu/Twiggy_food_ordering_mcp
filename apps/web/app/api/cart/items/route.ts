import { readBody, route } from "@/lib/api";
import { requireUser } from "@/lib/auth/request";
import { changeCart } from "@/lib/cart";
import { cartItemBody } from "@/lib/contracts/orders";

// A browser cookie must come from this origin; a bearer token needs no Origin.
export const POST = route(async (request) => {
  const { userId, conversationId } = await requireUser(request);
  const change = await readBody(request, cartItemBody);
  return Response.json(await changeCart(userId, change, conversationId));
});
