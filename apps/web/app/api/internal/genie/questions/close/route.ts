import { route } from "@/lib/api";
import { requireGenieService } from "@/lib/auth/request";
import { closeQuestion } from "@/lib/questions";

export const POST = route(async (request) => {
  const identity = await requireGenieService(request);
  return Response.json(await closeQuestion(identity));
});
