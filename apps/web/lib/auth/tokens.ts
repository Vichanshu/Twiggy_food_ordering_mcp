// Opaque random tokens. Only their SHA-256 hash is ever stored.
import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient, TokenChannel } from "@/generated/prisma/client";

export const SESSION_SECONDS = 7 * 24 * 60 * 60;
const GENIE_SECONDS = 15 * 60;

// Null never expires; such a token is ended by revoking it.
const LIFETIME_SECONDS: Record<TokenChannel, number | null> = {
  session: SESSION_SECONDS,
  genie: GENIE_SECONDS,
  mcp: null,
};

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Makes a token and the row to store for it. A Genie token must name its
 * conversation and the others must not; the database enforces this.
 */
export function newToken(channel: TokenChannel, conversationId?: string) {
  const token = `tw_${randomBytes(32).toString("base64url")}`;
  const lifetime = LIFETIME_SECONDS[channel];
  const row = {
    token_hash: hashToken(token),
    channel,
    conversation_id: conversationId ?? null,
    expires_at: lifetime === null ? null : new Date(Date.now() + lifetime * 1000),
  };
  return { token, row };
}

export type Identity = {
  userId: string;
  tokenId: string;
  channel: TokenChannel;
  conversationId: string | null;
};

/** Null for an unknown, expired or revoked token, or one of another channel. */
export async function findIdentity(
  db: PrismaClient,
  token: string,
  channels: TokenChannel[],
): Promise<Identity | null> {
  const found = await db.authToken.findUnique({ where: { token_hash: hashToken(token) } });
  if (!found || found.revoked_at || !channels.includes(found.channel)) return null;
  if (found.expires_at && found.expires_at <= new Date()) return null;
  return {
    userId: found.user_id,
    tokenId: found.id,
    channel: found.channel,
    conversationId: found.conversation_id,
  };
}
