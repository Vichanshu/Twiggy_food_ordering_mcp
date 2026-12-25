import { apiError } from "@/lib/api";

// Counts are kept in memory, so each server instance counts on its own.
const windows = new Map<string, { count: number; resetAt: number }>();

/** Counts this attempt and refuses it once `limit` is passed. */
export function rateLimit(key: string, limit: number, windowMinutes: number) {
  const now = Date.now();
  // Drop finished windows now and then, so the map cannot grow for ever.
  if (windows.size > 10_000) {
    for (const [old, window] of windows) if (window.resetAt <= now) windows.delete(old);
  }

  let window = windows.get(key);
  if (!window || window.resetAt <= now) {
    window = { count: 0, resetAt: now + windowMinutes * 60_000 };
    windows.set(key, window);
  }
  window.count += 1;
  if (window.count > limit) throw apiError("rate_limited", "Too many attempts. Try again later.");
}

/** The hosting proxy sets this header; without a proxy a caller can fake it. */
export function clientIp(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
}

export function resetRateLimits() {
  windows.clear();
}
