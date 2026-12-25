// Shared by the route handlers: errors and input checks.
import type { z } from "zod";
import { ERROR_STATUS, type ErrorCode } from "@/lib/contracts/common";

export function apiError(code: ErrorCode, message: string): Response {
  return Response.json({ code, message }, { status: ERROR_STATUS[code] });
}

/**
 * Wraps a route handler. Helpers refuse a request by throwing the error
 * response, so handlers read from top to bottom.
 */
export function route(handler: (request: Request) => Promise<Response>) {
  const answer = async (request: Request): Promise<Response> => {
    try {
      return await handler(request);
    } catch (error) {
      if (error instanceof Response) return error;
      // Only the name and code: database messages can quote hashes and input.
      const { name, code } = error as { name?: string; code?: string };
      console.error(`${request.method} ${new URL(request.url).pathname}: ${name} ${code ?? ""}`);
      return apiError("internal_error", "Something went wrong");
    }
  };
  return async (request: Request): Promise<Response> => {
    const response = await answer(request);
    // Answers belong to one user, so no browser or proxy may keep them.
    response.headers.set("Cache-Control", "no-store");
    return response;
  };
}

export async function readBody<Schema extends z.ZodType>(
  request: Request,
  schema: Schema,
): Promise<z.output<Schema>> {
  const json = await request.json().catch(() => {
    throw apiError("validation_error", "The body must be JSON");
  });
  const result = schema.safeParse(json);
  if (result.success) return result.data;

  const issue = result.error.issues[0];
  const field = issue.path.join(".");
  throw apiError("validation_error", field ? `${field}: ${issue.message}` : issue.message);
}
