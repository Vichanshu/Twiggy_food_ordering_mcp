// A throwaway database for tests. Needs a Postgres server on this machine, for
// example: TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import "dotenv/config";
import { PrismaClient } from "@/generated/prisma/client";

export const testServerUrl = process.env.TEST_DATABASE_URL;
const webDir = fileURLToPath(new URL("..", import.meta.url));

// Tests create and drop a database, so only a local server is ever accepted.
export function assertLocal(url: URL) {
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!local || url.searchParams.has("host") || url.searchParams.has("hostaddr")) {
    throw new Error(`TEST_DATABASE_URL must be a local server, not ${url.host}`);
  }
}

const connect = (url: string) =>
  new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

/** Creates an empty database with the migrations applied; `drop` removes it. */
export async function createTestDatabase(prepare?: (db: PrismaClient) => Promise<void>) {
  const target = new URL(testServerUrl!);
  assertLocal(target);
  const name = `twiggy_test_${randomBytes(6).toString("hex")}`;
  const server = connect(target.href);
  await server.$executeRawUnsafe(`CREATE DATABASE ${name}`);
  target.pathname = `/${name}`;
  const url = target.href;
  const db = connect(url);

  const prisma = (...args: string[]) =>
    execFileSync("npx", ["prisma", ...args], {
      cwd: webDir,
      env: { ...process.env, DIRECT_URL: url },
      encoding: "utf8",
    });
  async function drop() {
    await db.$disconnect();
    await server.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await server.$disconnect();
  }

  // The caller has no `drop` yet, so a failed setup cleans up after itself.
  try {
    await prepare?.(db);
    prisma("migrate", "deploy");
  } catch (error) {
    await drop();
    throw error;
  }

  return { url, db, prisma, drop };
}
