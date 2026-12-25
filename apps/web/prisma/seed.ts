// Run with: npm run db:seed
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.ts";
import { seed } from "./seed-data.ts";

const connectionString = process.env.DIRECT_URL;
if (!connectionString) throw new Error("DIRECT_URL is not set");

// Shown so that the target is never a surprise. The password is not printed.
console.log(`Seeding the database on ${new URL(connectionString).host}`);

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
try {
  console.log(await seed(db));
} finally {
  await db.$disconnect();
}
