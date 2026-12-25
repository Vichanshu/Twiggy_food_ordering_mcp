import { route } from "@/lib/api";
import { requireUser } from "@/lib/auth/request";
import { trackOrder } from "@/lib/orders";

export const GET = route(async (request, { params }: { params: Promise<{ id: string }> }) => {
  const { userId } = await requireUser(request);
  const { id } = await params;
  return Response.json(await trackOrder(userId, id));
});
