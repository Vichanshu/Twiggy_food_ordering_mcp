"use client";

import { useEffect, useState } from "react";
import type { z } from "zod";
import { api, message } from "@/lib/client";
import type { profileResponse } from "@/lib/contracts/auth";
import { CITIES } from "@/lib/rules/normalise";

type Profile = z.infer<typeof profileResponse>;

async function currentUserId() {
  return (await api<{ user: { id: string } }>("/api/auth/me")).user.id;
}

/** Where the food goes. Changing it saves the city to the profile. */
export function CitySelect({
  disabled,
  onSaving,
  onChange,
}: {
  disabled: boolean;
  onSaving: (saving: boolean) => void;
  onChange: () => void;
}) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [saving, setSaving] = useState(false);
  const [owner, setOwner] = useState("");

  useEffect(() => {
    Promise.all([currentUserId(), api<Profile>("/api/profile")])
      .then(([userId, loaded]) => {
        setOwner(userId);
        setProfile(loaded);
      })
      .catch(() => {
        // Without the profile there is nothing to show; the profile page still works.
      });
  }, []);

  async function save(city: string) {
    // Another tab may have signed in as someone else. This page is then theirs to reload.
    if ((await currentUserId()) !== owner) return location.reload();
    // Read again: either may have changed since this page opened.
    const [latest, cart] = await Promise.all([
      api<Profile>("/api/profile"),
      api<{ items: unknown[] }>("/api/cart"),
    ]);
    setProfile(latest);
    // The server drops what belongs to the old city, so say so first.
    const lost = [
      cart.items.length > 0 && "your cart will be emptied",
      latest.address && "your saved address will be cleared",
    ].filter(Boolean);
    if (lost.length && !confirm(`Change to ${city}? If you do, ${lost.join(" and ")}.`)) return;
    setProfile(await api<Profile>("/api/profile", "PATCH", { city }));
    onChange();
  }

  async function choose(city: string) {
    setSaving(true);
    onSaving(true);
    try {
      await save(city);
    } catch (error) {
      alert(message(error));
    }
    onSaving(false);
    setSaving(false);
  }

  if (!profile) return null;
  return (
    <select
      aria-label="Delivery city"
      className="cursor-pointer rounded bg-background text-xs opacity-70 outline-none hover:opacity-100 focus-visible:ring-2 focus-visible:ring-orange-600 disabled:cursor-not-allowed"
      disabled={disabled || saving}
      value={profile.city}
      onChange={(event) => void choose(event.target.value)}
    >
      {CITIES.map((name) => (
        <option key={name}>{name}</option>
      ))}
    </select>
  );
}
