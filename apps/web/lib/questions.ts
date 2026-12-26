// The questions Genie asks before it orders. Each has its own id and is bound to
// one user, one chat and one state of the cart. Answering it is done by the
// consent and approval endpoints, which claim it atomically.
import type { z } from "zod";
import { apiError } from "@/lib/api";
import type { Identity } from "@/lib/auth/tokens";
import type { openQuestionBody } from "@/lib/contracts/chat";
import { getDb } from "@/lib/db";
import { CONSENT_MINUTES, findCart, findOwnConfirmation, sum } from "@/lib/orders";
import { lockProfile } from "@/lib/profile";
import { needsConsent } from "@/lib/rules/dish-rules";

/** Opens a question for this chat, replacing any that was still open. */
export async function openQuestion(identity: Identity, body: z.output<typeof openQuestionBody>) {
  const { userId } = identity;
  const conversationId = identity.conversationId!;
  return getDb().$transaction(async (tx) => {
    const profile = await lockProfile(tx, userId);
    await tx.approvalQuestion.updateMany({
      where: { user_id: userId, conversation_id: conversationId, status: "open" },
      data: { status: "closed" },
    });

    let question;
    if (body.type === "consent") {
      const cart = await findCart(tx, userId);
      if (!cart || cart.version !== body.cart_version) {
        throw apiError("cart_changed", "The cart changed");
      }
      if (sum(cart) !== body.total || !needsConsent(body.total)) {
        throw apiError("total_changed", "The total changed");
      }
      question = {
        type: body.type,
        cart_version: cart.version,
        profile_version: profile.version,
        total: body.total,
        expires_at: new Date(Date.now() + CONSENT_MINUTES * 60_000),
      };
    } else {
      // Only a preview of this user and chat that is still unused and current.
      const preview = await findOwnConfirmation(tx, identity, body.confirmation_id);
      question = {
        type: body.type,
        confirmation_id: preview.id,
        cart_version: preview.cart_version,
        profile_version: preview.profile_version,
        total: preview.total,
        expires_at: preview.expires_at,
      };
    }

    const { id, expires_at } = await tx.approvalQuestion.create({
      data: { ...question, user_id: userId, conversation_id: conversationId },
    });
    return { question_id: id, expires_at: expires_at.toISOString() };
  });
}

/** The user said no, or moved on to something else. */
export async function closeQuestion(identity: Identity) {
  const { count } = await getDb().approvalQuestion.updateMany({
    where: {
      user_id: identity.userId,
      conversation_id: identity.conversationId!,
      status: "open",
    },
    data: { status: "rejected", answered_at: new Date() },
  });
  return { closed: count > 0 };
}

/**
 * Refuses a button that no longer answers anything, before the agent sees it.
 * The answer itself is checked again when it is recorded.
 */
export async function checkButton(
  userId: string,
  conversationId: string,
  questionId: string,
  action: "consent" | "confirm" | "reject",
) {
  const question = await getDb().approvalQuestion.findFirst({
    where: { id: questionId, user_id: userId, conversation_id: conversationId },
  });
  const wanted = { consent: "consent", confirm: "confirmation", reject: question?.type }[action];
  if (!question || question.type !== wanted) {
    throw apiError("question_invalid", "There is no such question");
  }
  if (question.status !== "open") {
    throw apiError("question_closed", "That question was already answered or replaced");
  }
  if (question.expires_at <= new Date()) {
    throw apiError("question_expired", "That question has expired. Preview the order again.");
  }
}

/** What a reloaded chat should still show, or null. */
export async function pendingQuestion(userId: string, conversationId: string) {
  const question = await getDb().approvalQuestion.findFirst({
    where: {
      user_id: userId,
      conversation_id: conversationId,
      status: "open",
      expires_at: { gt: new Date() },
    },
    include: { confirmation: true },
  });
  if (!question) return null;

  const { id: question_id, expires_at, total, cart_version, confirmation } = question;
  const expires = expires_at.toISOString();
  if (!confirmation) {
    return {
      type: "consent_required" as const,
      question_id,
      expires_at: expires,
      total,
      cart_version,
    };
  }
  // The confirmation id stays on the server: the button only sends question_id.
  const snapshot = confirmation.snapshot as Record<string, unknown>;
  return {
    type: "confirmation_required" as const,
    question_id,
    summary: { ...snapshot, total, cart_version, expires_at: expires },
  };
}
