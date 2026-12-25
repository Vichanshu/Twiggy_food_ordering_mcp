import type { Prisma } from "@/generated/prisma/client";

/**
 * Voids everything the user has approved but not yet used. Call it in the same
 * transaction as any change to the profile or cart.
 */
export async function voidApprovals(tx: Prisma.TransactionClient, userId: string) {
  const unused = { where: { user_id: userId, used_at: null }, data: { expires_at: new Date() } };
  await tx.orderConfirmation.updateMany(unused);
  await tx.highValueConsent.updateMany(unused);
  await tx.genieApproval.updateMany(unused);
  await tx.approvalQuestion.updateMany({
    where: { user_id: userId, status: "open" },
    data: { status: "closed" },
  });
}
