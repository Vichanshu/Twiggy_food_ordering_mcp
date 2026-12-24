import { afterEach, expect, test, vi } from "vitest";
import { GET } from "./route";

afterEach(() => vi.unstubAllEnvs());

test("reports an unconfigured database without failing", async () => {
  vi.stubEnv("DATABASE_URL", "");
  const response = await GET();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "ok", database: "not_configured" });
});

test("returns 503 without leaking details when the database is unreachable", async () => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:secret@127.0.0.1:1/none");
  vi.spyOn(console, "error").mockImplementation(() => {});
  const response = await GET();
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("secret");
});
