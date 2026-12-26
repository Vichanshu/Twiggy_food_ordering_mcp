"use client";

import { useEffect, useState } from "react";
import type { z } from "zod";
import { api, message } from "@/lib/client";
import type { profileResponse } from "@/lib/contracts/auth";
import { CITIES } from "@/lib/rules/normalise";

type Profile = z.infer<typeof profileResponse>;

/** Where the food goes. Changing it saves the city to the profile. */
export function CitySelect({ disabled, onChange }: { disabled: boolean; onChange: () => void }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api<Profile>("/api/profile")
      .then(setProfile)
      .catch(() => {
        // Without the profile there is nothing to show; the profile page still works.
      });
  }, []);

  async function choose(city: string) {
    // The server drops the old city's address, so say so first.
    if (profile?.address && !confirm(`Change to ${city}? Your saved address will be cleared.`)) {
      return;
    }
    setSaving(true);
    try {
      setProfile(await api<Profile>("/api/profile", "PATCH", { city }));
      onChange();
    } catch (error) {
      alert(message(error));
    }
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
