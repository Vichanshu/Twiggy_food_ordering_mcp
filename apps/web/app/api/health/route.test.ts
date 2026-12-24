import { expect, test } from "vitest";
import { GET } from "./route";

test("reports that the app is running", async () => {
  const response = GET();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "ok" });
});
