# Decisions

One entry per decision. Never rewrite an old entry: add a new one and mark the
old one `Superseded by D<number>`.

Format: `## D<number>. Title (date)`, then **Decision** and **Why**.

## D1. Next.js owns commerce, Python owns agent and MCP (2026-12-24)
**Decision:** Commerce rules live only in TypeScript services. MCP tools call
REST and never touch the database.
**Why:** One place for every rule, so no client can skip it.

## D2. Neon PostgreSQL with Prisma (2026-12-24)
**Decision:** Neon for development and production, with no local database.
Prisma migrates application tables; LangGraph manages its own tables in the
`langgraph` schema.
**Why:** The same database behaviour everywhere, and two migration tools that do
not interfere.

## D3. One Python service on MCP SDK 1.x (2026-12-24)
**Decision:** Agent and MCP server share one environment with `mcp>=1.28,<2`.
**Why:** `langchain-mcp-adapters` requires a version below 2.0. Runtime
compatibility still has to be proven in issue 2.

## D4. The model never places orders (2026-12-24)
**Decision:** A trusted graph node records the user's approval with the backend,
then calls `place_order` over MCP. The backend rejects a Genie confirmation
without that approval.
**Why:** A confirmation id alone does not prove the user agreed.

## D5. External clients consent in two steps (2026-12-24)
**Decision:** Above ₹2,000, `preview_order` returns `consent_required`; a second
call acknowledging total and cart version returns the confirmation id.
**Why:** The server cannot see another application's conversation. This is the
strongest rule it can enforce, and the limitation is documented.

## D6. Any cart or profile change voids approval (2026-12-24)
**Decision:** Confirmation, consent and approval are invalidated in the same
transaction as the change.
**Why:** An order must match exactly what the user saw.

## D7. Profile budget is soft, order budget is hard (2026-12-24)
**Decision:** The profile budget (500 if absent) guides and warns. A budget
stated for an order is enforced. The ₹2,000 consent is independent of both.
**Why:** Sample intent 5 has a budget of 400 and expects the above-₹2,000
question, which a hard profile budget would prevent.

## D8. Missing data is refused, not guessed (2026-12-24)
**Decision:** Unknown cities, allergens and diets are rejected. `is_open: false`
never accepts an order. Restaurant descriptions never reach a model.
**Why:** Safety cannot be promised for unlabelled data, and descriptions contain
injected instructions.

## D9. ETA calculation (2026-12-24)
**Decision:** `ceil(longest prep time + haversine km / 20 * 60)`, from saved
user coordinates or else the city's mean restaurant position.
**Why:** The data has no travel speed or user address; this is simple and
reproducible.

## D10. Prisma 7 and locked dependencies (2026-12-24)
**Decision:** `prisma` and `@prisma/client` are pinned to 7.10.1. npm overrides
raise `mysql2` and `effect` to patched versions. Python uses pip-tools with
hashes, on Python 3.13 and Node 24.
**Why:** `prisma` 8.0.1 has no matching `@prisma/client` release. The overrides
clear `npm audit` findings in Prisma's tooling.

## D11. Database connections verify the server (2026-12-24)
**Decision:** Use `sslmode=verify-full`. Python enforces it in code with
certifi's root certificates.
**Why:** `require` encrypts but need not check who the server is.

## D12. Keep one SDK 1.x service behind the Next.js rewrite (2026-12-24)
**Decision:** No fallback needed: `mcp` 1.30.0, stateless JSON responses, served
at `/mcp` through a Next.js rewrite. `GET` returns 405.
**Why:** Every client tested locally connected, including the newest one. A
stateless server has nothing to send on a `GET` stream.
