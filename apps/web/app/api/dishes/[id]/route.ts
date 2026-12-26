import { route } from "@/lib/api";
import { requireUser } from "@/lib/auth/request";
import { getDish } from "@/lib/catalog";
import { chatProfile } from "@/lib/profile";

export const GET = route(async (request, { params }: { params: Promise<{ id: string }> }) => {
  const identity = await requireUser(request);
  const { id } = await params;
  return Response.json(await getDish(await chatProfile(identity), id));
});
