# Architecture

`PLAN.md` holds the target design. This document describes what is built.

## Services

| Service | Path | Built so far |
|---|---|---|
| Web app and REST | `apps/web` | Placeholder page, `/api/health` |
| Agent and MCP | `apps/ai` | `/health`; `app/agent` and `app/mcp` are empty |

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

Both endpoints return `database` as `ok`, `not_configured` or `error` (HTTP
503). Connection details are never returned.
