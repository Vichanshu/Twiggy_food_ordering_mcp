import { readQuery, route } from "@/lib/api";
import { requireUser } from "@/lib/auth/request";
import { searchRestaurants } from "@/lib/catalog";
import { searchQuery } from "@/lib/contracts/catalog";
import { findProfile } from "@/lib/profile";

export const GET = route(async (request) => {
  const { userId } = await requireUser(request);
  const query = readQuery(request, searchQuery, ["exclude_allergens"]);
  return Response.json(await searchRestaurants(await findProfile(userId), query));
});
