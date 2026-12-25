import { apiError, readBody, route } from "@/lib/api";
import { hashPassword } from "@/lib/auth/password";
import { requireSameOrigin, sessionCookie } from "@/lib/auth/request";
import { newToken } from "@/lib/auth/tokens";
import { signupBody } from "@/lib/contracts/auth";
import { getDb } from "@/lib/db";
import { requireValue } from "@/lib/profile";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { normaliseAllergens, normaliseCity, normaliseDiet } from "@/lib/rules/normalise";

export const POST = route(async (request) => {
  requireSameOrigin(request);
  rateLimit(`signup:${clientIp(request)}`, 10, 60);
  const body = await readBody(request, signupBody);

  const city = requireValue(normaliseCity(body.city));
  const diet = requireValue(normaliseDiet(body.diet));
  const allergens = requireValue(normaliseAllergens(body.allergens));

  const session = newToken("session");
  const email = body.email.toLowerCase();
  const passwordHash = await hashPassword(body.password);
  try {
    // One nested write: the user, profile and session are created together or not at all.
    const user = await getDb().user.create({
      data: {
        email,
        name: body.name,
        password_hash: passwordHash,
        profile: {
          create: { city, diet, allergens },
        },
        auth_tokens: { create: session.row },
      },
      select: { id: true, email: true, name: true },
    });
    return Response.json(
      { user },
      { status: 201, headers: { "Set-Cookie": sessionCookie(session.token) } },
    );
  } catch (error) {
    // P2002 is the unique constraint; the email is the only value that can repeat.
    if ((error as { code?: string }).code !== "P2002") throw error;
    return apiError("email_taken", "An account with this email already exists");
  }
});
