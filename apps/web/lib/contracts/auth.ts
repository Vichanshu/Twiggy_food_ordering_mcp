import { z } from "zod";
import { allergen, diet, id, rupees } from "./common";

export const signupBody = z.strictObject({
  email: z.email(),
  password: z.string().min(8).max(128),
  name: z.string().min(1).max(80),
  // Every profile needs these two. Aliases are normalised by the server.
  city: z.string().min(1),
  diet: z.string().min(1),
  // Asked at signup so a new account is never ordered for without its allergies.
  allergens: z.array(z.string()).default([]),
});

export const loginBody = z.strictObject({
  email: z.email(),
  password: z.string().min(1).max(128),
});

const user = z.strictObject({
  id,
  email: z.email().nullable(),
  name: z.string().nullable(),
});

export const userResponse = z.strictObject({ user });

export const meResponse = z.strictObject({
  user,
  channel: z.enum(["session", "mcp", "genie"]),
});

export const tokenResponse = z.strictObject({ token: z.string().min(1) });

export const profileResponse = z.strictObject({
  address: z.string().nullable(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  city: z.string(),
  diet,
  allergens: z.array(allergen),
  budget: rupees,
  version: z.number().int().min(1),
});

// Requests take plain strings for city, diet and allergens because aliases such
// as "peanuts" are accepted. The server normalises them and refuses unknown words.
export const profilePatchBody = z.strictObject({
  address: z.string().min(1).max(200).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  city: z.string().optional(),
  diet: z.string().optional(),
  allergens: z.array(z.string()).optional(),
  budget: z.number().int().positive().optional(),
});

const evalProfile = z.strictObject({
  diet: z.string(),
  allergens: z.array(z.string()).default([]),
  city: z.string(),
  budget: z.number().int().positive().default(500),
});

// Both shapes are accepted and give the same flat profile.
export const evalTokenBody = z
  .union([evalProfile, z.strictObject({ profile: evalProfile })], {
    error: "Send diet and city, with optional allergens and budget",
  })
  .transform((body) => ("profile" in body ? body.profile : body));
