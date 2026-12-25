# Twiggy Genie

Order food from any AI assistant over MCP. This repository holds the commerce
API, the MCP server and the Genie web agent.

**Status:** foundation and an MCP connection test. See `docs/PROGRESS.md`.

## Layout

| Path | Contents |
|---|---|
| `apps/web` | Next.js: web app, REST APIs, Prisma |
| `apps/ai` | Python: LangGraph agent and MCP server |
| `data/` | Supplied dataset |
| `docs/` | Plan, architecture, decisions, progress |

## Requirements

Node 24, Python 3.13 and a [Neon](https://neon.com) project with a `dev` branch.
No local database is used.

## Setup

Web app:

```bash
cd apps/web
cp .env.example .env   # fill in the Neon strings
npm ci
npm run dev            # http://localhost:3000/api/health
```

Python service:

```bash
cd apps/ai
cp .env.example .env   # fill in the Neon direct string
python3 -m venv .venv && source .venv/bin/activate
pip install --require-hashes -r requirements.lock
pip install --require-hashes -r requirements-dev.lock
uvicorn app.main:app --reload --port 8000   # http://localhost:8000/health
```

The web health endpoint only reports that the app is running. The Python one
also reports `"database": "ok"` once its connection string works.

## API reference

[`docs/API.md`](docs/API.md) shows the input and output of every endpoint and
MCP tool. Most of them are not implemented yet.

## Try the MCP endpoint

Set `MCP_SPIKE_TOKEN` in `apps/ai/.env` (`openssl rand -hex 32`), run both apps,
and point a client at `http://localhost:3000/mcp` with the header
`Authorization: Bearer <token>`. There is one test tool, `ping`.

```bash
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp --transport http --header "Authorization: Bearer YOUR_TOKEN" --method tools/list
```

In VS Code, put this in `.vscode/mcp.json`; it asks for the token:

```json
{
  "inputs": [{ "type": "promptString", "id": "token", "description": "MCP token", "password": true }],
  "servers": {
    "twiggy": {
      "type": "http",
      "url": "http://localhost:3000/mcp",
      "headers": { "Authorization": "Bearer ${input:token}" }
    }
  }
}
```

## Database

With `DIRECT_URL` pointing to a **development** database:

```bash
cd apps/web && npm run db:deploy && npm run db:seed
```

The database tests run when `TEST_DATABASE_URL` points to a Postgres server on
your machine. They create a database of their own and drop it afterwards.

## Checks

```bash
cd apps/web && npm run lint && npm run typecheck && npm test && npm run build
```

```bash
cd apps/ai && ruff check . && ruff format --check . && mypy && pytest
```

## Changing Python dependencies

Edit `requirements.in`, then in `apps/ai`:

```bash
pip-compile --generate-hashes --strip-extras -o requirements.lock requirements.in
```

```bash
pip-compile --generate-hashes --strip-extras --allow-unsafe -o requirements-dev.lock requirements-dev.in
```
