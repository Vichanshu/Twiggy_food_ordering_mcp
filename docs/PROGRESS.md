# Progress

## Issue 1: monorepo and local environment (done, 2026-12-24)

Done:
- Folders, `.gitignore`, Next.js app, Python service, health endpoints
- Lockfiles: `package-lock.json`, hashed `requirements*.lock`
- Prisma initialised (no models yet)
- Lint, type check, tests and a CI workflow
- README, ARCHITECTURE, PLAN, PROGRESS

Verified:
- Both apps connect to Neon: `/api/health` and `/health` report `database: ok`
- A clean copy installs from the lockfiles and passes all checks

Follow-up for issue 19: the Python `/health` opens a database connection per
call, so rate limit it or restrict it at ingress before public deployment.

Changed during issue 2: the web `/api/health` no longer checks the database.

## Issue 2: MCP client, server and proxy compatibility (2026-12-24)

One `mcp` 1.30.0 server in the Python service, tested locally through the
Next.js `/mcp` rewrite.

| Client | Result |
|---|---|
| `langchain-mcp-adapters` 0.3.2 (`mcp` 1.30.0) | listed and called the tool |
| MCP Inspector 2.20.0 (CLI) | listed and called the tool |
| `mcp` 2.4.1 client (newest) | connected; fell back to protocol 2025-11-25 |
| VS Code 1.113.0 (agent mode, 2026-12-25) | listed and called the tool |

| Check | Result |
|---|---|
| Headers (`Authorization`, `Accept`, `MCP-*`, `Origin`) | arrive unchanged |
| `Host` seen by the Python service | the service's own host, not the web app's |
| `/mcp` redirect | none (`/mcp/` redirects to `/mcp` with 308) |
| Missing or wrong token | 401 with `WWW-Authenticate` |
| Unknown `Host` / `Origin` | 421 / 403 |
| `GET` / `DELETE` | 405 |
| SSE through the rewrite (`next dev` and `next start`) | not buffered |

Found and fixed: the SDK answered `GET` with a stream that never sent anything,
so the service now returns 405.

Limitation: the server does not speak protocol 2026-07-28. A client that offers
only that version, with no fallback, cannot connect.

Not tested: the rewrite on Vercel (issue 12).

## Issue 23: API and MCP contracts (2026-12-25)

- zod schemas for every REST endpoint and chat event, exported to
  `contracts/openapi.json` (`npm run openapi`).
- Pydantic input and output models for the eight MCP tools.
- Example responses in `contracts/mocks`, validated by tests in both apps.
- Readable reference in `docs/API.md`.
- Shared valid and invalid cases in `contracts/cases.json`.

Fixed after the pull request review: Python outputs have the REST bounds, the
two preview results are separate models, and the OpenAPI file states the request
rules, the matching error codes and HTTP 500.

Approval questions now have a `question_id` (D14), and `jsonschema` is a declared
development dependency.

For issues 3, 9, 13 and 14: approval questions need a server-side record that can
be claimed atomically, and the rules in `API.md` ("Approval questions") are not
enforced by the contracts.

Found in review, for issue 11: FastMCP (SDK 1.30.0) silently ignores unknown
tool arguments, so each tool must validate them with its model.

No endpoint or tool is implemented yet.

## Issue 3: database schema and seeding (2026-12-25)

14 tables, one migration, a repeatable verified seed and database tests, run
against a local Postgres 18. Seeded: 120 restaurants (9 closed), 3,000 dishes, 25
each. Applied to the Neon development branch, confirmed by the owner, with the
same seed counts and no schema drift.

Contract changes with it: signup takes `city` and `diet`; `add_to_cart`
`quantity` defaults to 1.

Data notes:
- No open restaurant in Pune, Bengaluru or Delhi has a biryani, so the sample
  intent asking for 10 paneer biryanis in Pune cannot be satisfied. The data and
  guardrails are unchanged; the evaluation will report it.
- The dataset README gives `add_to_cart` with D0001 (a Bengaluru dish) as an
  example but does not say which city the test user has.

## Issue 4: core rules (2026-12-25)

`apps/web/lib/rules/` (`normalise.ts`, `dish-rules.ts`, `eta.ts`) with tests,
including a check of the real dataset and intents. New setting
`ENFORCE_OPENING_HOURS`, off by default. No API, schema or contract changes; no
API uses the rules yet (issues 5 to 9).

## Issue 5: authentication and profiles (2026-12-25)

Signup, login, logout, `me`, MCP token creation and revocation, and reading and
changing the profile. Passwords use scrypt; only SHA-256 hashes of tokens are
stored. No schema or dependency changes.

Contract changes, approved: signup accepts `allergens`, and
`POST /api/auth/tokens/revoke` is new. Also 403 `forbidden` is now listed on the
endpoints that check `Origin`.

Tests call the route handlers against a throwaway local database
(`lib/test-database.ts`, shared with the database tests).

Limitations:
- Rate limits are counted per server instance, and the client address comes from
  `x-forwarded-for`, which only a hosting proxy makes trustworthy. The limit per
  account does not depend on it.
- That per-account limit lets someone block a known email's login for 15 minutes.
- Genie tokens can be made and checked, but nothing issues them until the agent
  is built.

## Issue 6: evaluator token endpoint (2026-12-25)

`POST /api/eval/token` creates a user with no login, its profile and a
non-expiring `mcp` token, and returns only the token. No contract, schema or
dependency changes; an unreadable body now gets a clearer message.

Not done until issue 11: `/mcp` does not accept the token yet.

The endpoint is public, so every call adds rows. It is limited to 300 calls per
address in 10 minutes, counted per server instance, which slows a flood but does
not stop one. Nothing deletes old test users.

## Issue 7: restaurant search and menus (2026-12-25)

`GET /api/restaurants`, `/api/restaurants/{id}/menu` and `/api/dishes/{id}`.
The city's restaurants are loaded and filtered in code (`lib/catalog.ts`) with
the same safety rules as ordering. Descriptions are never read from the
database. No contract, schema or dependency changes.

Tested on the real dataset, including every city, diet and single allergen.
`max_eta_minutes` and delivery times assume the fixed speed of D9.

## Issue 8: cart with guardrails (2026-12-25)

`GET /api/cart` and `POST /api/cart/items`. Each change is one transaction that
locks the user's profile row, so cart and profile changes cannot interleave.
`lib/approvals.ts` voids pending approvals for both.

Contract changes, approved: `POST /api/cart/items` lists 403 `forbidden`, takes
optional `reset` and `max_eta_minutes`, and the cart shows `max_eta_minutes`.
One migration adds that column. No dependency changes.

The migration was tested on a local database, including an upgrade of one that
already had a cart, then applied to the Neon development branch.

## Issue 9: preview, consent, confirmation and placement (2026-12-25)

`POST /api/orders/preview`, `POST /api/orders` and the two internal endpoints.
Every step is one transaction under the same lock as cart and profile changes.
No contract, schema or dependency changes.

A new order reports `PLACED`; later statuses, tracking and cancelling are issue
10. Approval questions and Genie tokens are created only by tests so far.

## Issue 10: order status, history, tracking and cancellation (2026-12-26)

`GET /api/orders`, `GET /api/orders/{id}` and `POST /api/orders/{id}/cancel`.
The status is a sped-up simulation worked out from the time since placing
(`lib/rules/order-status.ts`); `ORDER_STATUS_SECONDS` changes the times. No
contract, schema or dependency changes.

## Issue 11: MCP server (2026-12-26)

The eight tools on `/mcp`, each calling one REST endpoint with the caller's own
token; `ping` and `MCP_SPIKE_TOKEN` are removed. Tested with the MCP SDK client
against both apps and a local database, directly and through the web rewrite,
starting from evaluator tokens. No contract, schema or dependency changes.
MCP Inspector and a real client are still to be tried by hand.

### Client check by hand (2026-12-26)

The owner confirmed the tools work in MCP Inspector. In VS Code Copilot (Agent
mode) the owner searched, added to the cart, previewed, confirmed, placed and
tracked an order against the local apps.

## Issue 12: deployment setup (2026-12-26)

`requirements.lock` is renamed to `requirements.txt`, both apps have a
`vercel.json` for `sin1`, and `apps/ai/.vercelignore` hides `pyproject.toml`.
Vercel's manifest reader finds 0 packages with that file visible and all 67
pinned ones without it. Nothing is deployed yet.

Local `.env` files now point to a new Neon `dev` branch. It reports the schema up
to date, with 120 restaurants and 3000 dishes. The earlier branch, `production`,
is left for the deployed apps.

## Issue 12: public checks (2026-12-26)

Both projects are deployed. On the public addresses, directly and through the
web app:

- The evaluator endpoint returned exactly `{"token": "..."}`.
- All eight tools worked, including consent above Rs 2,000, and two users could
  not touch each other's order. This left test users and orders in production.
- `/mcp`: 401 for a bad token, 403 for an unknown origin, 405 for GET and
  DELETE, and `/mcp/` redirects to `/mcp`.
- Recent logs held no token or database address.
- After a quiet spell the Python service answered in 2.4 s, then 0.4 s. It was
  not idle for the whole 25 minutes.

Streaming was tested with a temporary Python app (8 messages, one a second),
since deleted. Messages arrived one at a time, but some streams then hung: 12 of
110 on one network and 2 of 20 on a phone hotspot, both from the same computer.
A similar stream from another host stalled 0 of 30 times, and 40 short requests
to the Python service all succeeded. The cause is unknown.

## Issue 13: Genie agent (2026-12-26)

Conversations, `/api/chat` and the agent are built; see ARCHITECTURE. Tested with
a scripted model against the real MCP server, and end to end with both services
on a local database: search, add, preview and history worked, another user got
404, and a second message during a reply got 429. No order can be placed yet.

With the real model (`gemini-3.1-flash-lite`) on the Neon `dev` branch it
searched, added, changed the quantity and previewed, and placed nothing when
asked to. That run found the profile budget being sent as a hard limit, and a
model call timing out; both are fixed. The timeout retry is covered by a test but
has not happened again with the real model.

Seen locally: replies took about 26 to 30 seconds, and one cart write failed once
with a database transaction timeout (P2028) in the existing cart code. Not tested
on Vercel.

## Issue 14: consent, confirmation and placement (2026-12-26)

Genie now asks, then places or cancels. Tests cover rejection, a cart edit, an
unrelated question, expiry, stale and wrong buttons, another chat, two
confirmations at once, a change or failure between approval and placement, and a
restart while a question waits. No migration.

With the real model on `dev`: consent above ₹2,000 led to a confirmation; a
button placed one order, a second press was refused, and a typed yes cancelled it.

Seen locally: the connection to the database was slow (2.8 s to connect), and
several cart writes failed with a transaction timeout (P2028). The agent did not
add twice, but ran out of turns on one edit. Not tested on Vercel.

## Issue 15: web screens (2026-12-26)

Signup, login, profile with MCP tokens, and one chat with a tool trace, approval
buttons and a live cart. The agent now streams the model's text.

Fixed while testing: leaving the page mid-reply could leave the chat locked,
because the cleanup was cancelled with the request (from issue 13).

In the browser on local servers against `dev`, at desktop and phone width: signed
up, chatted, added, previewed, confirmed with a double press (one request) and
placed an order; agreed above ₹2,000; reloaded with a question pending; rejected;
saw a change made through `/mcp` appear and disable old buttons; saved the
profile; created and revoked a token; signed out. Browser storage stayed empty.

Seen locally: the database timeout (P2028) from issue 14 failed several cart
writes, one preview and one placement. The transaction limit was then raised
from 5 to 15 seconds (waiting to start: 2 to 10 seconds). The stall notice is
covered by unit tests only. Not tested on Vercel.

## Issue 24: commerce and MCP regression tests (2026-12-26)

The suite grew with each issue and already covered the listed cases. Added: an
order refused after closing time under a fixed clock, and `scripts/test.sh` to
run both suites. Tests use a throwaway local Postgres, not a Neon branch. None
calls a language model; the evaluation (issue 18) is separate.

## Issue 18: agent evaluation (2026-12-27)

`apps/ai/evaluation/` runs the 40 supplied intents and 24 adversarial cases
through Genie on a new account each, and checks the public `/mcp` endpoint with
no model. After one prompt fix: 58 of 58 possible cases, no safety violations.
Six intents cannot be met with the data. Report in EVALUATION.md, with four weak
spots not yet fixed. Run locally against `dev`; the live run is issue 19.

## Issue 16: live order tracking and history (2026-12-27)

Added the order event stream (format in API.md), a browser watcher that falls
back to polling, a list of orders on their way above the chat, and the paginated
`/orders` page. The endpoint was already in the API contract, so no contract
changed, and there is no migration or new dependency.

415 web tests, type check and lint pass. Checked in a browser on a production
build against `dev`: an order placed over the API appeared without a reload,
status changed live, and with `EventSource` blocked each order was polled once
every 5 seconds. Not tested behind Caddy or on Vercel.

## Issue 17: preference memory from past orders (2026-12-27)

Preferences were already saved per user (issue 13). Added: "my usual", counted from order history
in code, and a stricter rule for what is remembered, newest first (D34). No migration or contract
change. 285 AI tests pass, 3 skipped.

Tried with the real model against `dev`: the usual was added after two orders of one dish and a
newer order of another; with no history Genie said so; a usual that now breaks an allergy was not
added, and Genie asked permission as in D28; "something spicy today" was not saved and "I never
like oily food, remember that" was. The full evaluation was not rerun.

## Issue 19: production hardening (2026-12-27, live checks pending)

Added request ids across both services, security headers, a limit on bearer-token requests, and a
test that every internal endpoint refuses a caller without the service key (D35). AI log lines now
print, and library URL logging is off. No migration.

424 web and 286 AI tests pass. A local production build against `dev` showed the headers, one chat
id in both logs and no token in either. The Git history holds no real secret (only placeholder
connection strings), and `npm audit` and `pip-audit` found no known vulnerabilities.

Still to do: merge, check the Vercel variables, then run the public MCP and task checks live.

## Issue 19: live stall in MCP connections (2026-12-27)

After pull request 51 was deployed, 61 and 57 of the 64 public MCP cases passed, the failures all
timeouts. About 1 in 80 `notifications/initialized` posts to the live `/mcp` never finished,
through the web app and straight to the AI service; tool calls, listing and connecting did not
stall. The library replies 202 and then hands the message on, and on Vercel that last step can
hang. It did not reproduce locally. Fix: an authenticated notification is now answered without
reaching the library, since a stateless server does nothing with it. 288 AI tests pass. To verify
after deployment.

## Issue 20: README, architecture and demo (2026-12-27)

Rewrote the README around trying and running the project, with limitations. Added to ARCHITECTURE
why it is built this way, and `docs/DEMO.md`. No code changed. The live checks of issue 19 were
postponed, so the stall fix and the demo steps are not verified on the live site.

## Issue 26: reliability and observability (2026-12-27)

Added spare keys and a backup model, one more try for a failed read, and a log line for each model
and tool call (D36). Backoff and friendly messages were already there. No migration or contract
change.

301 AI tests pass, 3 skipped, including simulated model failures and lost replies. With real
models, the backup finished a turn that the main model had started with a tool call, and an
invalid key moved to the next one.

## Issue 19: live checks (2026-12-27)

On the deployed site: 1,000 MCP `notifications/initialized` posts (500 through the web app, 500
direct) with no stall; public `/mcp` cases 59 of 64 (failed: `intent-02`, `intent-03`,
`intent-36`, `intent-39`, `adv-unrelated-at-confirm`, several with timeouts); 15 sample intents
and 8 safety chats through Genie 22 of 23 (`intent-25` changed a quantity instead of asking).
Some requests still took 30 to 300 seconds or timed out, including connection notices. Whether
that is the deployment or the laptop's network is not known, so issue 19 stays open.

## Issue 21: Hinglish and voice (2026-12-27)

Built on `feat/21-hinglish-voice` (D37). Web 426 tests and AI 322 tests pass (3 skipped), on a
local database. With real services, locally: the four Hinglish cases passed; Sarvam wrote four
computer-spoken Hinglish sentences correctly; and in a browser a clip fed in place of the
microphone was recorded, transcribed, sent by hand and answered in Hinglish, read aloud. Not
tried: a person's own voice, other browsers, phones and the deployed site.

## Issue 21: voice mode (2026-12-27)

Built on `feat/voice-mode` (D38). In a local browser, with computer-spoken clips fed in place of
the microphone and the browser's voice replaced by a recorder, one tap added a dosa, asked for
the order and placed it once with "Haan, confirm karo". One clip was misheard as "Haa, order
kaadu", which ordered nothing. Not tried: a real voice, real speech output, phones and the
deployed site.

## Issue 22: group ordering (2026-12-27)

Built on `feat/22-group-ordering` (D39). On a local database: web 452 tests and AI 330 tests pass,
the 68 public MCP cases pass, and the production build succeeds. In a browser, an owner shared a
cart, a friend with a dairy allergy signed up from the link and got a menu without dairy, added a
dish, and the owner placed the order for both. Merged, with the review fixes, and the migration is
applied in production. Not yet tried by two users on the live site.

## Issue 25: suggestions by time and weather (2026-12-27)

Built on `feat/25-suggestions` (D40). Tests cover each meal time, rain and heat, five kinds of
weather failure, diet, allergy, budget and cart restrictions, and the per-city cache; all 452 web
and 330 AI tests pass on a local database. In a browser with the real weather service and model,
tapping a suggestion added that dish. Not tried on the live site.
