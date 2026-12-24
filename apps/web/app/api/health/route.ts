import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!process.env.DATABASE_URL) {
    return Response.json({ status: "ok", database: "not_configured" });
  }
  try {
    await getDb().$queryRaw`SELECT 1`;
    return Response.json({ status: "ok", database: "ok" });
  } catch (error) {
    // The reason stays in server logs; callers get no connection details.
    console.error("health: database check failed", error);
    return Response.json({ status: "error", database: "error" }, { status: 503 });
  }
}
