// Calls from the browser to this app's own API. The session is an HttpOnly
// cookie, so no script ever sees or stores it.

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

/** A failed answer as an error. A signed-out browser is sent to the login page. */
export async function failure(response: Response): Promise<ApiError> {
  const body = await response.json().catch(() => ({}));
  if (response.status === 401 && !/^\/(login|signup)/.test(location.pathname)) {
    // A full load on purpose, so nothing of the old session stays in memory.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    location.assign("/login");
  }
  return new ApiError(body.code ?? "internal_error", body.message ?? "Something went wrong");
}

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw await failure(response);
  return response.json();
}

export function message(error: unknown): string {
  return error instanceof ApiError ? error.message : "Could not reach Twiggy. Try again.";
}
