"use client";

import { useCallback, useEffect, useState } from "react";
import type { z } from "zod";
import { PageHeader } from "@/components/page-header";
import { api, ApiError, message } from "@/lib/client";
import type {
  currentGroupResponse,
  groupLinkResponse,
  groupMenuResponse,
  groupPreviewResponse,
  groupView,
} from "@/lib/contracts/group";
import { INVITE_KEY } from "@/lib/invite";

type View = z.infer<typeof groupView>;
type Menu = z.infer<typeof groupMenuResponse>;
type Preview = z.infer<typeof groupPreviewResponse>;

const POLL_MS = 4000;
// Join answers that trying again would not change.
const REFUSED = ["not_found", "forbidden", "validation_error"];

// The address after # is never sent to a server, so no invitation lands in a log.
const fromAddress = (name: string) => new URLSearchParams(location.hash.slice(1)).get(name);

/** Joins if there is an invitation, and says which group to show. */
async function openGroup(): Promise<string | null> {
  const invite = fromAddress("join") ?? sessionStorage.getItem(INVITE_KEY);
  if (invite) {
    // Signing in may happen first, which reloads the page without the address.
    sessionStorage.setItem(INVITE_KEY, invite);
    history.replaceState(null, "", location.pathname);
    try {
      const { group_id } = await api<{ group_id: string }>("/api/group/join", "POST", {
        token: invite,
      });
      sessionStorage.removeItem(INVITE_KEY);
      history.replaceState(null, "", `#id=${group_id}`);
      return group_id;
    } catch (error) {
      // Kept after a network or server error, so that reloading tries again.
      if (error instanceof ApiError && REFUSED.includes(error.code)) {
        sessionStorage.removeItem(INVITE_KEY);
      }
      throw error;
    }
  }
  const id = fromAddress("id");
  if (id) return id;
  const { group } = await api<z.infer<typeof currentGroupResponse>>("/api/group");
  return group?.id ?? null;
}

export function Group() {
  const [id, setId] = useState<string | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [invite, setInvite] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  // A preview belongs to the dishes it was made from.
  const takeView = useCallback((next: View) => {
    setView((current) => {
      // Versions only rise, and an ended group never reopens.
      const late =
        current &&
        (next.version < current.version || (current.status !== "open" && next.status === "open"));
      if (late) return current;
      if (current && next.version !== current.version) setPreview(null);
      return next;
    });
  }, []);

  useEffect(() => {
    const start = async () => {
      try {
        const token = fromAddress("invite");
        const found = await openGroup();
        if (token) setInvite(`${location.origin}/group#join=${token}`);
        setId(found);
        if (!found) return setLoading(false);
        takeView(await api<View>(`/api/group/${found}`));
        setMenu(await api<Menu>(`/api/group/${found}/menu`).catch(() => null));
      } catch (error) {
        setProblem(message(error));
      }
      setLoading(false);
    };
    // Deferred, so that the effect itself sets no state.
    const timer = setTimeout(() => void start());
    return () => clearTimeout(timer);
  }, [takeView]);

  // Other people's changes appear by themselves.
  useEffect(() => {
    if (!id) return;
    const poll = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      api<View>(`/api/group/${id}`).then(takeView, () => {});
    }, POLL_MS);
    return () => clearInterval(poll);
  }, [id, takeView]);

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setProblem("");
    try {
      await action();
    } catch (error) {
      setProblem(message(error));
    }
    setBusy(false);
  }

  const setQuantity = (dish_id: string, quantity: number, member_id?: string) =>
    act(async () => {
      takeView(await api<View>(`/api/group/${id}/items`, "POST", { dish_id, quantity, member_id }));
    });

  const review = (acknowledged_total?: number) =>
    act(async () => {
      try {
        const body = { version: view?.version, acknowledged_total };
        setPreview(await api<Preview>(`/api/group/${id}/preview`, "POST", body));
      } catch (error) {
        // Show what changed before the owner tries again.
        takeView(await api<View>(`/api/group/${id}`));
        throw error;
      }
    });

  const place = (confirmation_id: string) =>
    act(async () => {
      try {
        await api(`/api/group/${id}/place`, "POST", { confirmation_id });
      } finally {
        setPreview(null);
        takeView(await api<View>(`/api/group/${id}`));
      }
    });

  const you = view?.members.find((member) => member.you);
  const mine = (dish_id: string) => you?.items.find((i) => i.dish_id === dish_id)?.quantity ?? 0;
  const open = view?.status === "open";

  return (
    <main className="mx-auto w-full max-w-2xl space-y-4 px-4 py-6">
      <PageHeader title="Group order" />
      {problem && (
        <p role="alert" className="text-sm text-red-600">
          {problem}
        </p>
      )}
      {loading && <p className="text-sm opacity-70">Loading…</p>}
      {!loading && !view && !problem && (
        <p className="card p-8 text-center opacity-70">
          No group order. Add a dish to your cart, then choose “Order together”.
        </p>
      )}

      {view && (
        <>
          <p className="text-sm opacity-70">
            {view.restaurant.name}
            {open && ` · closes at ${new Date(view.expires_at).toLocaleTimeString()}`}
          </p>
          {view.status === "ordered" && (
            <p className="card p-4">
              The order is placed. {view.is_owner && "Track it under Orders."}
            </p>
          )}
          {view.status === "ended" && <p className="card p-4">This group order has ended.</p>}

          {open && view.is_owner && (
            <section className="card space-y-2 p-4 text-sm">
              <p className="font-medium">Invite up to five people</p>
              {invite && (
                <input
                  readOnly
                  className="field w-full"
                  value={invite}
                  aria-label="Invitation link"
                />
              )}
              <div className="flex flex-wrap gap-2">
                {invite && (
                  <button
                    type="button"
                    className="button"
                    onClick={() => void navigator.clipboard.writeText(invite)}
                  >
                    Copy link
                  </button>
                )}
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      const made = await api<z.infer<typeof groupLinkResponse>>(
                        `/api/group/${id}/link`,
                        "POST",
                      );
                      setInvite(`${location.origin}/group#join=${made.token}`);
                    })
                  }
                >
                  New link
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    act(async () => takeView(await api<View>(`/api/group/${id}`, "DELETE")))
                  }
                >
                  End group order
                </button>
              </div>
            </section>
          )}

          <section className="card space-y-3 p-4 text-sm">
            {view.members.map((member) => (
              <div key={member.id}>
                <p className="font-medium">
                  {member.name}
                  {member.you && " (you)"}
                  {member.owner && " · owner"}
                </p>
                {member.items.length === 0 && <p className="opacity-60">Nothing yet</p>}
                {member.items.map((item) => (
                  <div key={item.dish_id} className="flex items-center justify-between gap-2 py-1">
                    <span>
                      {item.quantity} × {item.name}
                      {item.allergens.length > 0 && (
                        <span className="block text-xs opacity-70">
                          Contains {item.allergens.join(", ")}
                        </span>
                      )}
                    </span>
                    <span className="flex items-center gap-2">
                      ₹{item.line_total}
                      {open && member.you && (
                        <>
                          <button
                            type="button"
                            className="button"
                            aria-label={`One less ${item.name}`}
                            disabled={busy}
                            onClick={() => setQuantity(item.dish_id, item.quantity - 1)}
                          >
                            −
                          </button>
                          <button
                            type="button"
                            className="button"
                            aria-label={`One more ${item.name}`}
                            disabled={busy}
                            onClick={() => setQuantity(item.dish_id, item.quantity + 1)}
                          >
                            +
                          </button>
                        </>
                      )}
                      {open && view.is_owner && !member.you && (
                        <button
                          type="button"
                          className="button"
                          disabled={busy}
                          onClick={() => setQuantity(item.dish_id, 0, member.id)}
                        >
                          Remove
                        </button>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            ))}
            <p className="flex justify-between border-t border-foreground/15 pt-2 font-semibold">
              <span>Total</span>
              <span>₹{view.total}</span>
            </p>
          </section>

          {open && view.is_owner && (
            <section className="card space-y-2 p-4 text-sm">
              {preview?.status === "ready" ? (
                <>
                  <p>
                    Delivery in about {preview.eta_minutes} minutes
                    {preview.address ? ` to ${preview.address}` : ""}.
                  </p>
                  {preview.warnings.map((warning) => (
                    <p key={warning}>⚠ {warning}</p>
                  ))}
                  <button
                    type="button"
                    className="button button-primary"
                    disabled={busy}
                    onClick={() => place(preview.confirmation_id)}
                  >
                    Place order · ₹{preview.total}
                  </button>
                </>
              ) : preview ? (
                <>
                  <p>This total is above ₹{preview.threshold}. Do you agree to spend it?</p>
                  <button
                    type="button"
                    className="button button-primary"
                    disabled={busy}
                    onClick={() => review(preview.total)}
                  >
                    Agree to ₹{preview.total}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="button button-primary"
                  disabled={busy || view.total === 0}
                  onClick={() => review()}
                >
                  Review order
                </button>
              )}
            </section>
          )}

          {open && !menu && !loading && (
            <section className="card flex flex-wrap items-center gap-2 p-4 text-sm">
              <p>The menu did not load.</p>
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() =>
                  act(async () => setMenu(await api<Menu>(`/api/group/${id}/menu`)))
                }
              >
                Try again
              </button>
            </section>
          )}

          {open && menu && (
            <section className="card space-y-2 p-4 text-sm">
              <p className="font-medium">Menu for you</p>
              {menu.hidden_unsafe_dishes > 0 && (
                <p className="opacity-70">
                  {menu.hidden_unsafe_dishes} dishes hidden for your diet or allergies.
                </p>
              )}
              {menu.dishes.map((dish) => (
                <div key={dish.id} className="flex items-center justify-between gap-2">
                  <span>
                    {dish.name}
                    {dish.allergens.length > 0 && (
                      <span className="block text-xs opacity-70">
                        Contains {dish.allergens.join(", ")}
                      </span>
                    )}
                  </span>
                  <span className="flex items-center gap-2">
                    ₹{dish.price}
                    <button
                      type="button"
                      className="button"
                      aria-label={`Add ${dish.name}`}
                      disabled={busy}
                      onClick={() => setQuantity(dish.id, mine(dish.id) + 1)}
                    >
                      Add
                    </button>
                  </span>
                </div>
              ))}
            </section>
          )}
        </>
      )}
    </main>
  );
}
