// Shared by the route handlers: errors and input checks.
import type { z } from "zod";
import { ERROR_STATUS, type ErrorCode } from "@/lib/contracts/common";

// Only confirmation_used has something extra: the order it already made.
export function apiError(code: ErrorCode, message: string, extra?: { order_id: string }): Response {
  return Response.json({ code, message, ...extra }, { status: ERROR_STATUS[code] });
}

const describe = (request: Request) =>
  `${request.headers.get("x-request-id") ?? "-"} ${request.method} ${new URL(request.url).pathname}`;

/**
 * Wraps a route handler. Helpers refuse a request by throwing the error
 * response, so handlers read from top to bottom.
 */
export function route<Args extends unknown[]>(
  handler: (request: Request, ...args: Args) => Promise<Response>,
) {
  // The extra argument is what Next.js passes for a path such as [id].
  const answer = async (request: Request, ...args: Args): Promise<Response> => {
    try {
      return await handler(request, ...args);
    } catch (error) {
      if (error instanceof Response) return error;
      // Only the name and code: database messages can quote hashes and input.
      const { name, code } = error as { name?: string; code?: string };
      console.error(`${describe(request)}: ${name} ${code ?? ""}`);
      return apiError("internal_error", "Something went wrong");
    }
  };
  return async (request: Request, ...args: Args): Promise<Response> => {
    const response = await answer(request, ...args);
    // Answers belong to one user, so no browser or proxy may keep them.
    response.headers.set("Cache-Control", "no-store");
    // Refusals and failures only, without the query, body or any header value.
    if (response.status >= 400) console.log(`${describe(request)} ${response.status}`);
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
  return validate(json, schema);
}

/** Query parameters. Those named in `lists` may be repeated. */
export function readQuery<Schema extends z.ZodType>(
  request: Request,
  schema: Schema,
  lists: string[] = [],
): z.output<Schema> {
  const params = new URL(request.url).searchParams;
  const entries = [...new Set(params.keys())].map((key) => {
    const values = params.getAll(key);
    // A repeated single value stays a list, so the schema refuses it.
    return [key, lists.includes(key) || values.length > 1 ? values : values[0]];
  });
  return validate(Object.fromEntries(entries), schema);
}

function validate<Schema extends z.ZodType>(input: unknown, schema: Schema): z.output<Schema> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;

  const issue = result.error.issues[0];
  const field = issue.path.join(".");
  throw apiError("validation_error", field ? `${field}: ${issue.message}` : issue.message);
}
