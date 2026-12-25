// scrypt from Node's standard library, with one of the OWASP settings.
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const OPTIONS = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const KEY_LENGTH = 64;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_LENGTH, OPTIONS, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

/** Returns "salt:hash". */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `${salt.toString("base64url")}:${key.toString("base64url")}`;
}

/**
 * Pass null when there is no such user. The work is still done, so the response
 * time does not reveal which emails have accounts.
 */
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored) {
    await derive(password, randomBytes(16));
    return false;
  }
  const [salt, hash] = stored.split(":");
  const key = await derive(password, Buffer.from(salt, "base64url"));
  return timingSafeEqual(key, Buffer.from(hash, "base64url"));
}
