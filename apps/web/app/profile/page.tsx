"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { z } from "zod";
import { McpTokens } from "@/components/mcp-tokens";
import { ProfileFields } from "@/components/profile-fields";
import { api, message } from "@/lib/client";
import type { profileResponse } from "@/lib/contracts/auth";

async function currentUser() {
  return (await api<{ user: { id: string } }>("/api/auth/me")).user.id;
}

export default function Profile() {
  const router = useRouter();
  const [profile, setProfile] = useState<z.infer<typeof profileResponse> | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [owner, setOwner] = useState("");

  useEffect(() => {
    Promise.all([currentUser(), api<z.infer<typeof profileResponse>>("/api/profile")])
      .then(([user, loaded]) => {
        setOwner(user);
        setProfile(loaded);
      })
      .catch((error) => setNote(message(error)));
  }, []);

  // Another tab may have signed in as someone else. This page is then theirs to reload.
  async function sameAccount() {
    if ((await currentUser()) === owner) return true;
    location.reload();
    return false;
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!profile) return;
    const form = new FormData(event.currentTarget);
    const entered = {
      city: String(form.get("city")),
      diet: String(form.get("diet")),
      allergens: form.getAll("allergens").map(String),
      budget: Number(form.get("budget")),
      address: String(form.get("address")).trim(),
    };
    // Only what was changed is sent, so an old page cannot undo newer settings,
    // and a new city does not keep the old city's address.
    const before = { ...profile, address: profile.address ?? "" };
    const changes = Object.fromEntries(
      Object.entries(entered).filter(
        ([name, value]) => String(value) !== String(before[name as keyof typeof entered]),
      ),
    );
    // The API has no way to clear an address, so an empty box leaves it.
    if (!entered.address) delete changes.address;
    setSaving(true);
    try {
      if (!(await sameAccount())) return;
      setProfile(await api<z.infer<typeof profileResponse>>("/api/profile", "PATCH", changes));
      setNote("Saved.");
    } catch (error) {
      setNote(message(error));
    } finally {
      setSaving(false);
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
        <form key={profile.version} onSubmit={save} className="space-y-4">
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
          <button type="submit" className="button button-primary w-full" disabled={saving}>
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
      <McpTokens sameAccount={sameAccount} />
      <button type="button" className="button" onClick={signOut}>
        Sign out
      </button>
    </main>
  );
}
