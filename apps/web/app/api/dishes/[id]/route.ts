import { route } from "@/lib/api";
import { requireUser } from "@/lib/auth/request";
import { getDish } from "@/lib/catalog";
import { findProfile } from "@/lib/profile";

export const GET = route(async (request, { params }: { params: Promise<{ id: string }> }) => {
  const { userId } = await requireUser(request);
  const { id } = await params;
  return Response.json(await getDish(await findProfile(userId), id));
});
