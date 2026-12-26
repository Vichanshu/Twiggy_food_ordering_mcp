"use client";

import { useState } from "react";
import { api, message } from "@/lib/client";

/** The token is kept only in this component, so leaving the page forgets it. */
export function McpTokens() {
  const [token, setToken] = useState("");
  const [note, setNote] = useState("");

  async function create() {
    setNote("");
    try {
      const created = await api<{ token: string }>("/api/auth/tokens", "POST");
      setToken(created.token);
    } catch (error) {
      setNote(message(error));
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
    try {
      await api("/api/auth/tokens/revoke", "POST");
      setToken("");
      setNote("All MCP tokens are revoked.");
    } catch (error) {
      setNote(message(error));
    }
  }

  return (
    <section className="space-y-3 border-t border-foreground/15 pt-6">
      <h2 className="text-lg font-semibold">Use Twiggy from another assistant</h2>
      <p className="text-sm opacity-70">
        Add the <code>/mcp</code> address of this site to your MCP client, with a token as the Bearer
        header. Anyone holding a token can order as you.
      </p>
      {token && (
        <div className="space-y-2">
          <p className="text-sm font-medium">Copy it now. It is not shown again.</p>
          <code className="block rounded-lg bg-foreground/8 p-3 text-sm break-all">{token}</code>
          <button type="button" className="button" onClick={copy}>
            Copy token
          </button>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="button" onClick={create}>
          Create token
        </button>
        <button type="button" className="button" onClick={revoke}>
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
