import { route } from "@/lib/api";
import { requireSession } from "@/lib/auth/request";
import { getDb } from "@/lib/db";
import { conversationView } from "@/lib/genie";

export const POST = route(async (request) => {
  const { userId } = await requireSession(request);
  const conversation = await getDb().conversation.create({ data: { user_id: userId } });
  return Response.json(conversationView(conversation), { status: 201 });
});

export const GET = route(async (request) => {
  const { userId } = await requireSession(request);
  const conversations = await getDb().conversation.findMany({
    where: { user_id: userId },
    orderBy: [{ created_at: "desc" }, { id: "desc" }],
    take: 100,
  });
  return Response.json({ conversations: conversations.map(conversationView) });
});
