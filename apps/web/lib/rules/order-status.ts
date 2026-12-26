// The delivery simulation. Nothing runs in the background: the status is worked
// out from the time since the order was placed. It is sped up so a demo finishes
// in minutes, and is unrelated to the delivery estimate (eta_minutes).

const STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;

export type OrderStatus = (typeof STATUSES)[number] | "CANCELLED";

/** Seconds after placing at which each status starts. PLACED is always 0. */
export function statusOffsets(
  setting = process.env.ORDER_STATUS_SECONDS || "30,120,240,420",
): number[] {
  const offsets = [0, ...setting.split(",").map(Number)];
  const increasing = offsets.every(
    (seconds, i) => i === 0 || (Number.isInteger(seconds) && seconds > offsets[i - 1]),
  );
  if (offsets.length !== STATUSES.length || !increasing) {
    const message = "ORDER_STATUS_SECONDS must be four increasing whole numbers above 0";
    console.error(message);
    throw new Error(message);
  }
  return offsets;
}

/** The statuses reached by `now`, oldest first. The last one is the current status. */
export function orderTimeline(
  placedAt: Date,
  cancelledAt: Date | null,
  now: Date,
  offsets = statusOffsets(),
): { status: OrderStatus; at: Date }[] {
  const end = cancelledAt ?? now;
  const timeline: { status: OrderStatus; at: Date }[] = offsets
    .map((seconds, i) => ({
      status: STATUSES[i],
      at: new Date(placedAt.getTime() + seconds * 1000),
    }))
    // PLACED stays even if another server's clock is a little behind.
    .filter(({ at }, i) => i === 0 || at <= end);
  if (cancelledAt) timeline.push({ status: "CANCELLED", at: cancelledAt });
  return timeline;
}

/** Nothing changes after these. */
export function isFinal(status: OrderStatus): boolean {
  return status === "DELIVERED" || status === "CANCELLED";
}

export function canCancel(status: OrderStatus): boolean {
  return status === "PLACED" || status === "ACCEPTED";
}
