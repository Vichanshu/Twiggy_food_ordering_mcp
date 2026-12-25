import { route } from "@/lib/api";
import { requireUser } from "@/lib/auth/request";
import { viewCart } from "@/lib/cart";

export const GET = route(async (request) => {
  const { userId } = await requireUser(request);
  return Response.json(await viewCart(userId));
});
