import { readQuery, route } from "@/lib/api";
import { requireUser } from "@/lib/auth/request";
import { getMenu } from "@/lib/catalog";
import { menuQuery } from "@/lib/contracts/catalog";
import { chatProfile } from "@/lib/profile";

export const GET = route(async (request, { params }: { params: Promise<{ id: string }> }) => {
  const identity = await requireUser(request);
  const query = readQuery(request, menuQuery, ["exclude_allergens"]);
  const { id } = await params;
  return Response.json(await getMenu(await chatProfile(identity), id, query));
});
