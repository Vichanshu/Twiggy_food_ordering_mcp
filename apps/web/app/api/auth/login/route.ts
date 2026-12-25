import { apiError, readBody, route } from "@/lib/api";
import { verifyPassword } from "@/lib/auth/password";
import { requireSameOrigin, sessionCookie } from "@/lib/auth/request";
import { newToken } from "@/lib/auth/tokens";
import { loginBody } from "@/lib/contracts/auth";
import { getDb } from "@/lib/db";
import { clientIp, rateLimit } from "@/lib/rate-limit";

export const POST = route(async (request) => {
  requireSameOrigin(request);
  rateLimit(`login:ip:${clientIp(request)}`, 30, 15);
  const body = await readBody(request, loginBody);
  const email = body.email.toLowerCase();
  // Per account as well, so changing address does not give more guesses.
  rateLimit(`login:email:${email}`, 10, 15);

  const found = await getDb().user.findUnique({ where: { email } });
  const matches = await verifyPassword(body.password, found?.password_hash ?? null);
  if (!found || !matches) return apiError("unauthorized", "Wrong email or password");

  const session = newToken("session");
  await getDb().authToken.create({ data: { user_id: found.id, ...session.row } });
  return Response.json(
    { user: { id: found.id, email: found.email, name: found.name } },
    { headers: { "Set-Cookie": sessionCookie(session.token) } },
  );
});
