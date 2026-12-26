import { readBody, route } from "@/lib/api";
import { requireGenieService } from "@/lib/auth/request";
import { openQuestionBody } from "@/lib/contracts/chat";
import { openQuestion } from "@/lib/questions";

export const POST = route(async (request) => {
  const identity = await requireGenieService(request);
  const body = await readBody(request, openQuestionBody);
  return Response.json(await openQuestion(identity, body), { status: 201 });
});
