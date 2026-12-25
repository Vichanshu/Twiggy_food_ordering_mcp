import { route } from "@/lib/api";
import { requireUser } from "@/lib/auth/request";
import { cancelOrder } from "@/lib/orders";

export const POST = route(async (request, { params }: { params: Promise<{ id: string }> }) => {
  const { userId } = await requireUser(request);
  const { id } = await params;
  return Response.json(await cancelOrder(userId, id));
});
