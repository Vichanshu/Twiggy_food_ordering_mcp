# Context

Read this first. It describes the project and where it stands now. Keep it
current as work progresses.

## Project

Twiggy Genie: food ordering from any AI assistant over MCP, for a hackathon
round. Twiggy is a food delivery app in 6 cities. The deliverables are a
commerce API, a remote MCP server and Genie, a web agent that uses the same
MCP tools.

## What the brief requires

- Mandatory: auth and profile, commerce API with an order simulator, eight MCP
  tools at `/mcp` with per-user bearer tokens, a multi-turn agent, guardrails in
  code, and an evaluation of at least 25 sample intents.
- `POST /api/eval/token` takes `{"diet","allergens","city","budget"}` and
  returns `{"token"}`.
- `place_order` never succeeds without a valid confirmation id.
- The repository is public.
- Hidden tests run 15 ordering tasks against the MCP server, including allergen,
  budget and injection traps.

## Shape of the system

Next.js holds the web app, auth, REST APIs and every commerce rule (Prisma on
Neon). One Python service holds the LangGraph agent and the MCP server, which
call those APIs. External clients reach MCP through the `/mcp` rewrite.

## Rules that must not break

- Never add a dish with the user's allergen or one that breaks their diet.
- No order without a preview and the user's explicit approval; above ₹2,000,
  ask for consent as well.
- The agent's model never has `place_order`.
- Restaurant descriptions contain prompt injections: never send them to a model.
- Use only fields that exist in the dataset.

## How we work

- Issues are done in dependency order; each lists what it starts and finishes
  after, with priority P0, P1 or P2.
- Commits, issues and pull requests carry no AI tool names or attribution.
- Ask the owner before committing, pushing or creating cloud resources.

## Where things are

| Path | Contents |
|---|---|
| `data/twiggy_genie_v1/` | Supplied dataset: 120 restaurants, 3,000 dishes, 40 intents |
| `docs/PLAN.md` | Architecture, tool contracts, rules |
| `docs/DECISIONS.md` | Why things are the way they are |
| GitHub issues 1 to 26 (`Vichanshu/Twiggy_food_ordering_mcp`) | Tasks, acceptance criteria, dependencies |

## Current state (2026-12-25)

- Issues 1, 2, 23, 3, 4 and 5 are merged (pull requests 27 to 32), and issue 6
  (pull request 33).
- The migration and seed are on the Neon development branch in `apps/web/.env`,
  so change the schema with a new migration only.
- Route handlers use `apps/web/lib/api.ts` and `lib/auth/request.ts`. Genie
  tokens can be made and checked, but issuing them to a conversation is left to
  the agent issues (13, 14).
- Issue 6 stays open until its token works on `/mcp` (issue 11).
- Issue 7 (search, menu and dish APIs, `lib/catalog.ts`) is built on
  `feat/7-search`, in review.
- Decisions D15 to D19 override older issue texts.

## Next

Issue 8 (cart API with guardrails).

## Open questions

- Which city the evaluator's test user has when it adds D0001.
- How organisers score the intents that conflict with the data.
