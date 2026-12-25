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

## Current state (2026-12-24)

- Issue 1 is merged into `main` (pull request 27) and closed.
- Issue 2 is merged into `main` (pull request 28).
- Issue 23 (contracts) is merged (pull request 29).
- Issue 3 is built on `feat/3-database-schema`, not committed, awaiting the
  owner's review. The migration and seed are applied to the Neon development
  branch in `apps/web/.env`, so change the schema with a new migration only.
- Decisions D15 and D16 override older issue texts.
- Coding principles are in `AGENTS.md`; follow them for all code.
- Local `.env` files hold the connection strings and are not tracked.

## Next

Issue numbers are not the working order (23 to 26 were added later). Work one at
a time in this order, each on a new branch from `origin/main`:

2, 23, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 18, 19, 20, then
16, 26, 17, 21, 22, 25.

Issue 24 (regression tests) runs alongside 5 to 11 and closes after 11.

## Open questions

- Which city the evaluator's test user has when it adds D0001.
- How organisers score the intents that conflict with the data.
