"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { z } from "zod";
import { api, message } from "@/lib/client";
import type { currentGroupResponse, groupLinkResponse } from "@/lib/contracts/group";

/** Turns the cart into a group order, or leads back to the one that is open. */
export function ShareCart({ open, hasItems }: { open: boolean; hasItems: boolean }) {
  const router = useRouter();
  const [hasGroup, setHasGroup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    if (!open) return;
    api<z.infer<typeof currentGroupResponse>>("/api/group").then(
      ({ group }) => setHasGroup(group !== null),
      () => {},
    );
  }, [open]);

  async function share() {
    setBusy(true);
    setProblem("");
    try {
      // Asked again here: the answer from when the cart opened may be old or missing.
      const { group } = await api<z.infer<typeof currentGroupResponse>>("/api/group");
      const question = "This ends your open group order, and its dishes are lost. Continue?";
      if (group && !window.confirm(question)) return setBusy(false);
      const made = await api<z.infer<typeof groupLinkResponse>>("/api/group", "POST");
      router.push(`/group#id=${made.group_id}&invite=${made.token}`);
    } catch (error) {
      setProblem(message(error));
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 pt-4 text-sm">
      {hasGroup && (
        <Link className="button block text-center" href="/group">
          Open your group order
        </Link>
      )}
      {hasItems && (
        <>
          <button type="button" className="button w-full" disabled={busy} onClick={share}>
            Order together
          </button>
          <p className="text-xs opacity-70">
            Moves this cart into a group order you share by link.
          </p>
        </>
      )}
      {problem && (
        <p role="alert" className="text-red-600">
          {problem}
        </p>
      )}
    </div>
  );
}
