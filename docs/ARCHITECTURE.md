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

## Health

The web app's `/api/health` returns `{"status": "ok"}` and checks nothing else.
The Python service's `/health` also returns `database` as `ok`,
`not_configured` or `error` (HTTP 503), without connection details.

## MCP endpoint

Clients call `/mcp` on the web app, which rewrites to the Python service
(`AI_SERVICE_URL`, read when the web app is built). The server is stateless and
answers with JSON. It requires a bearer token and checks `Host` and `Origin`
against `MCP_ALLOWED_HOSTS` and `MCP_ALLOWED_ORIGINS`.

Until issue 11 there is one tool, `ping`, and one token, `MCP_SPIKE_TOKEN`.

## Contracts

[`API.md`](API.md) lists the input and output of every endpoint and tool. The
schemas are in `apps/web/lib/contracts` (REST) and `apps/ai/app/mcp/schemas.py`
(MCP), with shared example responses in `contracts/mocks`.

## Database

[`DATABASE.md`](DATABASE.md) has the ER diagram, constraints and safety rules.
Prisma owns the `public` schema; LangGraph owns `langgraph`.
