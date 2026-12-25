import { describe, expect, test } from "vitest";
import { canCancel, orderTimeline, statusOffsets } from "@/lib/rules/order-status";

const placed = new Date("2026-12-25T13:00:00Z");
const after = (seconds: number) => new Date(placed.getTime() + seconds * 1000);
const offsets = statusOffsets("30,120,240,420");

describe("order status", () => {
  test.each([
    [-5, "PLACED"],
    [0, "PLACED"],
    [29.999, "PLACED"],
    [30, "ACCEPTED"],
    [119.999, "ACCEPTED"],
    [120, "PREPARING"],
    [239.999, "PREPARING"],
    [240, "OUT_FOR_DELIVERY"],
    [419.999, "OUT_FOR_DELIVERY"],
    [420, "DELIVERED"],
    [100_000, "DELIVERED"],
  ])("%s seconds after placing is %s", (seconds, status) => {
    expect(orderTimeline(placed, null, after(seconds), offsets).at(-1)!.status).toBe(status);
  });

  test("a cancelled order stops where it was", () => {
    const timeline = orderTimeline(placed, after(45), after(5000), offsets);
    expect(timeline).toEqual([
      { status: "PLACED", at: placed },
      { status: "ACCEPTED", at: after(30) },
      { status: "CANCELLED", at: after(45) },
    ]);
  });

  test("only new and accepted orders can be cancelled", () => {
    expect(canCancel("PLACED")).toBe(true);
    expect(canCancel("ACCEPTED")).toBe(true);
    for (const status of ["PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"] as const) {
      expect(canCancel(status)).toBe(false);
    }
  });

  test("the times can be set", () => {
    expect(statusOffsets("1, 2, 3, 4")).toEqual([0, 1, 2, 3, 4]);
  });

  test.each(["30,120,240", "30,120,240,420,500", "0,1,2,3", "30,30,240,420", "120,30,240,420",
    "a,b,c,d", "1.5,2,3,4", "-1,2,3,4", "30,,240,420"])("refuses %j", (setting) => {
    expect(() => statusOffsets(setting)).toThrow("four increasing");
  });
});
