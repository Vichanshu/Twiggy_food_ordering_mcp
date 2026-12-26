import { route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { orderEvents } from "@/lib/order-events";
import { trackOrder } from "@/lib/orders";

export const GET = route(async (request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  // Checked on every read, so signing out ends an open stream.
  const read = async () => trackOrder((await requireSession(request)).userId, id);
  // Read before the stream starts, so a refusal is an ordinary 401 or 404.
  const first = await read();
  return new Response(orderEvents(first, read, request.signal), {
    headers: {
      "Content-Type": "text/event-stream",
      // For a proxy that would otherwise hold the events back.
      "X-Accel-Buffering": "no",
    },
  });
});
