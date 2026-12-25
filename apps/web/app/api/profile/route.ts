import { readBody, route } from "@/lib/api";
import { requireSession, requireUser } from "@/lib/auth/request";
import { profilePatchBody } from "@/lib/contracts/auth";
import { getDb } from "@/lib/db";
import { profileView, updateProfile } from "@/lib/profile";

export const GET = route(async (request) => {
  const { userId } = await requireUser(request);
  const profile = await getDb().profile.findUniqueOrThrow({ where: { user_id: userId } });
  return Response.json(profileView(profile));
});

export const PATCH = route(async (request) => {
  const { userId } = await requireSession(request);
  const patch = await readBody(request, profilePatchBody);
  // An empty change changes nothing, so it voids nothing.
  const profile =
    Object.keys(patch).length === 0
      ? await getDb().profile.findUniqueOrThrow({ where: { user_id: userId } })
      : await updateProfile(userId, patch);
  return Response.json(profileView(profile));
});
