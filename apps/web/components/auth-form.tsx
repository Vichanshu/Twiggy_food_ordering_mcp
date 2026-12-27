"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ProfileFields } from "@/components/profile-fields";
import { api, message } from "@/lib/client";
import { INVITE_KEY } from "@/lib/invite";

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const signup = mode === "signup";

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const fields = Object.fromEntries(form);
    setBusy(true);
    setProblem("");
    try {
      const body = signup ? { ...fields, allergens: form.getAll("allergens") } : fields;
      await api(`/api/auth/${mode}`, "POST", body);
      // Someone who followed an invitation goes back to it.
      router.push(sessionStorage.getItem(INVITE_KEY) ? "/group" : "/");
    } catch (error) {
      setProblem(message(error));
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-6 px-4 py-8">
      <div className="text-center">
        <h1 className="text-3xl font-semibold tracking-tight">
          Twiggy <span className="text-orange-600">Genie</span>
        </h1>
        <p className="mt-1 text-sm opacity-70">
          Say what you feel like eating. You confirm every order.
        </p>
      </div>
      <form onSubmit={submit} className="card space-y-4 p-6">
        {signup && (
          <label className="label">
            Name
            <input name="name" className="field" required maxLength={80} autoComplete="name" />
          </label>
        )}
        <label className="label">
          Email
          <input name="email" type="email" className="field" required autoComplete="email" />
        </label>
        <label className="label">
          Password
          <input
            name="password"
            type="password"
            className="field"
            required
            minLength={signup ? 8 : 1}
            maxLength={128}
            autoComplete={signup ? "new-password" : "current-password"}
          />
        </label>
        {signup && <ProfileFields />}
        {problem && (
          <p role="alert" className="text-sm text-red-600">
            {problem}
          </p>
        )}
        <button type="submit" className="button button-primary w-full" disabled={busy}>
          {signup ? "Create account" : "Sign in"}
        </button>
      </form>
      <p className="text-center text-sm">
        {signup ? "Already have an account? " : "New here? "}
        <Link className="underline" href={signup ? "/login" : "/signup"}>
          {signup ? "Sign in" : "Create an account"}
        </Link>
      </p>
    </main>
  );
}
