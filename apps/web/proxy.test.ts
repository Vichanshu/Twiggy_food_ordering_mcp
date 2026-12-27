import { NextRequest } from "next/server";
import { expect, test } from "vitest";
import { proxy } from "@/proxy";

const idFor = (given?: string) => {
  const headers: Record<string, string> = given ? { "x-request-id": given } : {};
  const request = new NextRequest("http://localhost:3000/api/cart", { headers });
  return proxy(request).headers.get("x-request-id");
};

test("every request gets an id, and only a safe one of the caller's is kept", () => {
  expect(idFor()).toMatch(/^[0-9a-f-]{36}$/);
  expect(idFor()).not.toBe(idFor());
  expect(idFor("trace-12345678")).toBe("trace-12345678");
  expect(idFor("short")).not.toBe("short");
  expect(idFor("has spaces and = signs")).toMatch(/^[0-9a-f-]{36}$/);
});
