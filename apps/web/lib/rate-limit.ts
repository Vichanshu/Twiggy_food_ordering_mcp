import { apiError } from "@/lib/api";

// Counts are kept in memory, so each server instance counts on its own.
const MAX_COUNTERS = 10_000;
const windows = new Map<string, { count: number; resetAt: number }>();

/** Counts this attempt and refuses it once `limit` is passed. */
export function rateLimit(key: string, limit: number, windowMinutes: number) {
  const now = Date.now();
  let window = windows.get(key);
  if (!window || window.resetAt <= now) {
    // When full, forget the oldest counter so memory cannot grow without limit.
    if (!window && windows.size >= MAX_COUNTERS) windows.delete(windows.keys().next().value!);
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
