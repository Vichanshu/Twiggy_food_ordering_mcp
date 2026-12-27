"use client";

import { useState } from "react";
import { api, message } from "@/lib/client";

/** The token is kept only in this component, so leaving the page forgets it. */
export function McpTokens({ sameAccount }: { sameAccount: () => Promise<boolean> }) {
  // One action at a time, so a revoke cannot be overtaken by a creation.
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState("");
  const [note, setNote] = useState("");

  async function create() {
    setNote("");
    setBusy(true);
    try {
      if (!(await sameAccount())) return;
      const created = await api<{ token: string }>("/api/auth/tokens", "POST");
      setToken(created.token);
    } catch (error) {
      setNote(message(error));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(token);
      setNote("Copied.");
    } catch {
      setNote("Select the token and copy it.");
    }
  }

  async function revoke() {
    setBusy(true);
    try {
      if (!(await sameAccount())) return;
      await api("/api/auth/tokens/revoke", "POST");
      setToken("");
      setNote("All MCP tokens are revoked.");
    } catch (error) {
      setNote(message(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card space-y-3 p-5">
      <h2 className="font-semibold">Use Twiggy from another assistant</h2>
      <p className="text-sm opacity-70">
        Add the <code>/mcp</code> address of this site to your MCP client, with a token as the Bearer
        header. Anyone holding a token can order as you.
      </p>
      {token && (
        <div className="space-y-2">
          <p className="text-sm font-medium">Copy it now. It is not shown again.</p>
          <code className="block rounded-lg bg-foreground/8 p-3 text-sm break-all">{token}</code>
          {/* Only drawn after a click, so the browser's address is known. */}
          <p className="text-sm break-all">
            Server address: <code>{location.origin}/mcp</code>
          </p>
          <button type="button" className="button" onClick={copy}>
            Copy token
          </button>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="button" onClick={create} disabled={busy}>
          Create token
        </button>
        <button type="button" className="button" onClick={revoke} disabled={busy}>
          Revoke all tokens
        </button>
      </div>
      {note && (
        <p role="status" className="text-sm">
          {note}
        </p>
      )}
    </section>
  );
}
