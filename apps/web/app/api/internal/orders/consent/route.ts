import { readBody, route } from "@/lib/api";
import { requireGenieService } from "@/lib/auth/request";
import { consentBody } from "@/lib/contracts/orders";
import { recordConsent } from "@/lib/orders";

export const POST = route(async (request) => {
  const identity = await requireGenieService(request);
  const body = await readBody(request, consentBody);
  return Response.json(await recordConsent(identity, body), { status: 201 });
});
