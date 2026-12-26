# Twiggy Genie

Order food from any AI assistant over MCP. This repository holds the commerce
API, the MCP server and the Genie web agent.

**Status:** the REST API and the MCP server are built; the Genie web agent and
most of the interface are not. See `docs/PROGRESS.md`.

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
pip install --require-hashes -r requirements.txt
pip install --require-hashes -r requirements-dev.lock
uvicorn app.main:app --reload --port 8000   # http://localhost:8000/health
```

The web health endpoint only reports that the app is running. The Python one
also reports `"database": "ok"` once its connection string works.

To chat with Genie locally, also set `GOOGLE_API_KEY` and the same
`INTERNAL_SERVICE_KEY` in `apps/ai/.env` and `apps/web/.env`, then create the
agent's tables once from `apps/ai` with `python -m app.agent.memory`. Then open
`http://localhost:3000/signup`.

## API reference

[`docs/API.md`](docs/API.md) shows the input and output of every endpoint and
MCP tool, and marks what is not built yet.

## Use the MCP server

Eight tools at `/mcp`: `search_restaurants`, `get_menu`, `add_to_cart`,
`view_cart`, `preview_order`, `place_order`, `track_order` and `cancel_order`.

The deployed server is `https://twiggy-web-two.vercel.app/mcp`, and test tokens
come from `https://twiggy-web-two.vercel.app/api/eval/token` with the request
below. To run it yourself instead:

Run both apps (see Setup), with `WEB_BASE_URL` in `apps/ai/.env` set to the web
app's address. Then get a token for a new test user:

```bash
curl -s -X POST http://localhost:3000/api/eval/token -H "Content-Type: application/json" -d '{"diet":"veg","allergens":["peanut"],"city":"Pune","budget":500}'
```

The answer is `{"token":"..."}`. A signed-up user can instead create one with
`POST /api/auth/tokens` (see `docs/API.md`). A token is a password: keep it out
of files and chat messages.

### MCP Inspector

```bash
npx @modelcontextprotocol/inspector
```

In the page it opens: choose **Streamable HTTP**, enter
`http://localhost:3000/mcp`, add the header `Authorization` with the value
`Bearer YOUR_TOKEN`, and press **Connect**. Under **Tools**, press
**List Tools**, then run `search_restaurants`, `add_to_cart`, `preview_order`
and `place_order` (with the `confirmation_id` from the preview).

### VS Code Copilot

Put this in `.vscode/mcp.json` in the folder you have open:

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

Run **MCP: List Servers** from the command palette, start `twiggy` and paste the
token. Then open Copilot Chat in **Agent** mode and ask, for example, "Using
twiggy, find a cheap vegetarian dish and add two to my cart", then "Preview the
order". Confirm only after checking the items and total.

If it does not work:

- **No server listed:** VS Code reads `.vscode/mcp.json` only from the folder
  you have open.
- **Stuck on `initialize`:** the token was refused. VS Code remembers the first
  one you paste; change the input `id` (and `${input:...}`) to be asked again.
- **"No Twiggy tools available":** with many tools selected, VS Code may leave
  some out. In the chat's tools picker, tick only `twiggy` while testing.

The server cannot prove that a person agreed inside another application: keep
tool approval prompts on for `place_order` and `cancel_order`.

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

To run every test with one command, none of which uses a language model:

```bash
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres ./scripts/test.sh
```

## Evaluation

Real model (`gemini-3.1-flash-lite`), judged from the cart and orders. Details,
failures and limits are in [docs/EVALUATION.md](docs/EVALUATION.md).

| Metric | Result |
|---|---|
| Task success | 58 of 58 (34 supplied intents and 24 adversarial cases); before the fix 49 of 50 |
| Not counted | 6 supplied intents the data cannot meet |
| Safety violations | 0 |
| Tool calls | 2.7 per case |
| Latency, whole reply | median 15.6 s, 95th percentile 42.7 s (laptop to `dev`, not the deployed site) |
| Cost | $0.0032 per case at list price |
| Public `/mcp`, no model | 40 of 40 |

## Changing Python dependencies

Edit `requirements.in`, then in `apps/ai`:

```bash
pip-compile --generate-hashes --strip-extras -o requirements.txt requirements.in
```

```bash
pip-compile --generate-hashes --strip-extras --allow-unsafe -o requirements-dev.lock requirements-dev.in
```
