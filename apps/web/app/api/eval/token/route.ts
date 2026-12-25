import { readBody, route } from "@/lib/api";
import { newToken } from "@/lib/auth/tokens";
import { evalTokenBody } from "@/lib/contracts/auth";
import { getDb } from "@/lib/db";
import { checkBudget, requireValue } from "@/lib/profile";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { normaliseAllergens, normaliseCity, normaliseDiet } from "@/lib/rules/normalise";

// Public by the brief: the evaluator has no account, cookie or key.
export const POST = route(async (request) => {
  // High enough for automated test runs; it only slows a flood down.
  rateLimit(`eval:${clientIp(request)}`, 300, 10);
  const body = await readBody(request, evalTokenBody);

  checkBudget(body.budget);
  const city = requireValue(normaliseCity(body.city));
  const diet = requireValue(normaliseDiet(body.diet));
  const allergens = requireValue(normaliseAllergens(body.allergens));

  // A new user every time, with no email or password, so test runs share nothing.
  const { token, row } = newToken("mcp");
  await getDb().user.create({
    data: {
      profile: { create: { city, diet, allergens, budget: body.budget } },
      auth_tokens: { create: row },
    },
  });
  return Response.json({ token });
});
