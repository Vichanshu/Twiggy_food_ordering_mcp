# Architecture

`PLAN.md` holds the target design. This document describes what is built.

## Services

| Service | Path | Built so far |
|---|---|---|
| Web app and REST | `apps/web` | Placeholder page, `/api/health` |
| Agent and MCP | `apps/ai` | `/health`; `/mcp` with a test tool; `app/agent` is empty |

## Database and migration ownership

Neon PostgreSQL for development and production.

| Schema | Owner | How it changes |
|---|---|---|
| `public` | Prisma, in `apps/web/prisma` | `npm run db:migrate` (dev), `npm run db:deploy` (production) |
| `langgraph` | LangGraph saver and store | their `setup()` calls, from issue 13 |

Neither tool may manage the other's schema.

Database connections verify the server's certificate and host name
(`verify-full`). The Python service enforces this in code using certifi's roots;
new connection points, such as the LangGraph saver, must do the same.

| Connection | Variable | Used by |
|---|---|---|
| Pooled | `DATABASE_URL` | the web app at runtime |
| Direct | `DIRECT_URL` | Prisma migrations, LangGraph |

## Deployment

Two Vercel projects from this repository, both in Singapore (`sin1`, next to the
database). Merging to `main` deploys both. Migrations are run by hand.

The web app is `https://twiggy-web-two.vercel.app` (MCP clients use its `/mcp`)
and the Python service is `https://twiggy-ai-sooty.vercel.app`.

| Project root | Environment variables |
|---|---|
| `apps/web` | `DATABASE_URL` (pooled), `AI_SERVICE_URL`, `INTERNAL_SERVICE_KEY`, `ENFORCE_OPENING_HOURS=false` |
| `apps/ai` | `WEB_BASE_URL`, `MCP_ALLOWED_HOSTS`, `MCP_ALLOWED_ORIGINS` (the last two are JSON lists) |

- `AI_SERVICE_URL` is read when the web app is built: redeploy it after changing.
- `MCP_ALLOWED_HOSTS` names the Python project's own host.
- `apps/ai/.vercelignore` hides `pyproject.toml`. It holds only tool settings,
  and Vercel would read it instead of `requirements.txt` and install nothing.
- The Python service gets no database address until the agent needs one.

One Neon project has two branches:

| Branch | Used by |
|---|---|
| `production` | the deployed apps only |
| `dev` | local `.env` files |

Never put the `production` strings in a local `.env`: `npm run db:migrate` can
reset the database it points to. To apply a new migration to the live site, try
it on `dev` first, then run it once from `apps/web` with the production direct
string given only to that command:

```bash
DIRECT_URL='<production direct string>' npm run db:deploy
```

## Health

The web app's `/api/health` returns `{"status": "ok"}` and checks nothing else.
The Python service's `/health` also returns `database` as `ok`,
`not_configured` or `error` (HTTP 503), without connection details.

## MCP endpoint

Clients call `/mcp` on the web app, which rewrites to the Python service
(`AI_SERVICE_URL`, read when the web app is built). The server is stateless and
answers with JSON. It requires a bearer token and checks `Host` and `Origin`
against `MCP_ALLOWED_HOSTS` and `MCP_ALLOWED_ORIGINS`.

Every request's token is checked with `GET /api/auth/me`, so revoking one works
at once, and each tool calls one REST endpoint with that token
(`apps/ai/app/mcp/`). The server holds no rules of its own.

| Part | File |
|---|---|
| Sign-in, tool list and tool calls | `server.py` |
| REST calls and error shape | `web_api.py` |
| Tool inputs and outputs | `schemas.py` |

## Authentication

Route handlers in `apps/web` identify the caller through `lib/auth/request.ts`:
a session cookie for the browser, or a bearer token (`mcp` or `genie`) for
everything else. Tokens are random, and only their hashes are in `auth_tokens`.
The details are in `API.md`.

## Contracts

[`API.md`](API.md) lists the input and output of every endpoint and tool. The
schemas are in `apps/web/lib/contracts` (REST) and `apps/ai/app/mcp/schemas.py`
(MCP), with shared example responses in `contracts/mocks`.

## Database

[`DATABASE.md`](DATABASE.md) has the ER diagram, constraints and safety rules.
Prisma owns the `public` schema; LangGraph owns `langgraph`.

## Rules

Pure functions in `apps/web/lib/rules/`, with no database access. Every API must
apply them; neither a client nor a model can skip them.

| Area | Rule |
|---|---|
| Diet | `veg`: `veg_type` veg. `jain`: veg **and** `jain_friendly`. `eggetarian`: veg or egg. `nonveg`: all |
| Order diet | A dish must pass the profile diet and the one asked for this order |
| Allergens | Profile allergens plus this order's exclusions; nothing is ever removed |
| City | The restaurant must be in the user's city |
| Availability | `is_open: false` never takes orders. Opening hours (IST, may pass midnight) count only when `ENFORCE_OPENING_HOURS=true` |
| Money | `max_price` and `max_total` are hard limits. The profile budget only warns. Consent is needed strictly above 2,000 rupees |
| ETA | `ceil(longest prep_minutes + haversine km / 20 * 60)`; saved coordinates, else the mean of the city's restaurants. A maximum ETA is a hard limit |

### Words people use
`normalise.ts` maps them to dataset values, ignoring capitals, spaces, hyphens
and underscores.

- Diets: `vegetarian`, `non-veg`, `non vegetarian`.
- Allergens: `milk`, `lactose` (dairy); `wheat` (gluten); `soya`; `groundnut`
  (peanut); `prawn`, `shrimp`, `crab` (shellfish); `nuts` (peanut and tree nut);
  plurals.
- Cities: `Bangalore`, `Bombay`, `Madras`, `Poona`, `New Delhi`.

### Unknown diets and allergens
An unknown word, such as `sesame`, `fish` or `vegan`, returns `validation_error`
with a message naming it. A list with one unknown allergen fails as a whole.

The Genie agent (issues 13 and 14) must handle this as follows:
- Explain it plainly, for example: "Our catalogue does not currently classify
  sesame as an allergen. Please verify the ingredients with the restaurant before
  ordering, as we cannot guarantee that the dish is sesame-free."
- Never drop the allergy and continue, never claim a dish is safe, and never
  place the order while safety cannot be established.
