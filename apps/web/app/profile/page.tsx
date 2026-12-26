"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { z } from "zod";
import { McpTokens } from "@/components/mcp-tokens";
import { ProfileFields } from "@/components/profile-fields";
import { api, message } from "@/lib/client";
import type { profileResponse } from "@/lib/contracts/auth";

export default function Profile() {
  const router = useRouter();
  const [profile, setProfile] = useState<z.infer<typeof profileResponse> | null>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    api<z.infer<typeof profileResponse>>("/api/profile")
      .then(setProfile)
      .catch((error) => setNote(message(error)));
  }, []);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const address = String(form.get("address")).trim();
    try {
      const saved = await api<z.infer<typeof profileResponse>>("/api/profile", "PATCH", {
        city: form.get("city"),
        diet: form.get("diet"),
        allergens: form.getAll("allergens"),
        budget: Number(form.get("budget")),
        // The API has no way to clear an address, so an empty box leaves it.
        ...(address && { address }),
      });
      setProfile(saved);
      setNote("Saved.");
    } catch (error) {
      setNote(message(error));
    }
  }

  async function signOut() {
    try {
      await api("/api/auth/logout", "POST");
      router.push("/login");
    } catch (error) {
      setNote(message(error));
    }
  }

  return (
    <main className="mx-auto w-full max-w-md space-y-6 px-4 py-6">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Profile</h1>
        <Link className="button" href="/">
          Back to chat
        </Link>
      </header>
      {profile ? (
        <form onSubmit={save} className="space-y-4">
          <ProfileFields {...profile} />
          <label className="label">
            Usual budget (₹)
            <input
              name="budget"
              type="number"
              min={1}
              step={1}
              required
              className="field"
              defaultValue={profile.budget}
            />
          </label>
          <label className="label">
            Delivery address
            <input
              name="address"
              className="field"
              maxLength={200}
              defaultValue={profile.address ?? ""}
            />
          </label>
          <button type="submit" className="button button-primary w-full">
            Save
          </button>
        </form>
      ) : (
        <p className="opacity-70">Loading…</p>
      )}
      {note && (
        <p role="status" className="text-sm">
          {note}
        </p>
      )}
      <McpTokens />
      <button type="button" className="button" onClick={signOut}>
        Sign out
      </button>
    </main>
  );
}
