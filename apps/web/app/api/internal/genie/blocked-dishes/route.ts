import { readQuery, route } from "@/lib/api";
import { requireGenieService } from "@/lib/auth/request";
import { blockedDishes } from "@/lib/catalog";
import { blockedDishesQuery } from "@/lib/contracts/chat";

export const GET = route(async (request) => {
  const identity = await requireGenieService(request);
  const query = readQuery(request, blockedDishesQuery, ["exclude_allergens"]);
  return Response.json(await blockedDishes(identity, query));
});
