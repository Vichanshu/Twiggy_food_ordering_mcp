# Twiggy Genie

Order food from any AI assistant over MCP, or by chatting with Genie on the web.
Both use the same commerce rules: diet, allergies, opening state and budget are
enforced by the API, so neither a model nor a client can skip them.

| | |
|---|---|
| Web app | https://twiggy-food-ordering-mcp.vercel.app |
| MCP endpoint | `https://twiggy-food-ordering-mcp.vercel.app/mcp` |
| Test tokens | `POST https://twiggy-food-ordering-mcp.vercel.app/api/eval/token` |

The food, restaurants, orders and delivery are simulated from the supplied
dataset. Nothing is charged or delivered.

## Try it in one minute

Get a token for a new test user:

```bash
curl -s -X POST https://twiggy-food-ordering-mcp.vercel.app/api/eval/token -H "Content-Type: application/json" -d '{"diet":"veg","allergens":["peanut"],"city":"Pune","budget":500}'
```

Connect any MCP client to the endpoint above with the header
`Authorization: Bearer YOUR_TOKEN` (see [Use the MCP server](#use-the-mcp-server)).
Or sign up on the web app and chat with Genie.

## Test access

- **Web app:** open the link above and create an account with any email address and
  a password of at least 8 characters. No verification is needed.
- **MCP or API:** the command above returns a token for a new test user. No account
  or key is needed.

## Feature status

| Feature | Status |
|---|---|
| Eight MCP tools, with per-user tokens | Done |
| Diet, allergy and budget rules enforced by the API | Done |
| Preview, consent above ₹2,000, confirmation, tracking, cancelling | Done |
| Genie chat: questions when unclear, preference memory, usual order | Done |
| Web app: sign-up, profile, chat, live cart, order history | Done |
| Hinglish and hands-free voice mode | Done; see Limitations for voice |
| Group ordering through a shared link | Done; two users tried locally |
| Suggestions by time of day and weather | Done |
| Payments, real restaurants and delivery | Not built: simulated from the dataset |

## What it does

- Search, menu, cart, preview, place, track and cancel, as eight MCP tools.
- Diet and allergies from the profile are applied to every search and cart.
- Nothing is ordered without a preview and a confirmation; above ₹2,000 a
  separate consent comes first.
- Genie asks when a request is unclear, remembers lasting tastes, and can order
  your usual.
- Order status updates live on the web app.
- Order together: share a link, and each person adds dishes checked against their
  own diet and allergies. Only the owner can place the order.
- **Suggest something** on a new chat offers real dishes for the time of day and the weather, within your
  diet, allergies and budget. Weather data by [Open-Meteo.com](https://open-meteo.com/)
  ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
- Genie understands Hinglish. In voice mode you talk and it answers aloud, up to
  placing the order with a spoken yes.

How it works, and why, is in [ARCHITECTURE.md](ARCHITECTURE.md). A
walkthrough to show it is in [docs/DEMO.md](docs/DEMO.md).

## Layout

| Path | Contents |
|---|---|
| `apps/web` | Next.js: web app, REST APIs, Prisma |
| `apps/ai` | Python: LangGraph agent and MCP server |
| `data/` | Supplied dataset |
| `contracts/` | Example responses shared by both apps' tests |
| `docs/` | API, database, evaluation, demo, decisions |

## Run it locally

You need Node 24, Python 3.13 and a [Neon](https://neon.com) project with a `dev`
branch. The apps do not use a local database.

**1. Web app**

```bash
cd apps/web
cp .env.example .env   # fill in the two Neon strings and INTERNAL_SERVICE_KEY
npm ci
npm run db:deploy      # create the tables
npm run db:seed        # load the dataset
npm run dev            # http://localhost:3000
```

**2. Python service**, in a second terminal

```bash
cd apps/ai
cp .env.example .env   # Neon direct string, GOOGLE_API_KEY, the same INTERNAL_SERVICE_KEY
python3 -m venv .venv && source .venv/bin/activate
pip install --require-hashes -r requirements.txt
pip install --require-hashes -r requirements-dev.lock
python -m app.agent.memory                  # create the agent's tables, once
uvicorn app.main:app --reload --port 8000
```

`GOOGLE_API_KEY` comes from Google AI Studio and is only needed to chat with
Genie; the MCP server works without it. `SARVAM_API_KEY`, from the Sarvam
dashboard, turns on voice mode. `http://localhost:8000/health` should
report `"database": "ok"`. Then open `http://localhost:3000/signup`.

Only ever put **development** database strings in a local `.env`.

## API reference

[`docs/API.md`](docs/API.md) shows the input and output of every endpoint and MCP
tool.

## Use the MCP server

Eight tools at `/mcp`: `search_restaurants`, `get_menu`, `add_to_cart`,
`view_cart`, `preview_order`, `place_order`, `track_order` and `cancel_order`.

Use the deployed server and a token from the request above. For a local one, run
both apps and ask `http://localhost:3000/api/eval/token` for the token. A
signed-up user can also create a token on the profile page. A token is a
password: keep it out of files and chat messages.

### MCP Inspector

```bash
npx @modelcontextprotocol/inspector
```

In the page it opens: choose **Streamable HTTP**, enter
the MCP address, add the header `Authorization` with the value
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
      "url": "https://twiggy-food-ordering-mcp.vercel.app/mcp",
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

The database tests need a Postgres server on your machine. They create a
database of their own and drop it afterwards.

## Evaluation

Real model (`gemini-3.1-flash-lite`), judged from the cart and orders. Method,
failures and limits are in [docs/EVALUATION.md](docs/EVALUATION.md).

| Metric | Result |
|---|---|
| Task success | 58 of 58 (34 supplied intents and 24 adversarial cases); before the fix 49 of 50 |
| Not counted | 6 supplied intents the data cannot meet |
| Safety violations | 0 |
| Asking when it matters (ambiguity cases) | 24 of 28 |
| Tool calls | 2.7 per case |
| Latency, whole reply | median 15.6 s, 95th percentile 42.7 s (laptop to `dev`, not the deployed site) |
| Cost | $0.0032 per case at list price |
| Public `/mcp`, no model | 40 of 40 |

These ran locally, before the usual-order feature, the deployment hardening and
the four Hinglish cases added later, which passed on their own run.

On the deployed site (2026-12-27): the public `/mcp` cases passed 59 of 64, and
15 sample intents with 8 safety chats passed 22 of 23.

**A failure we found and fixed.** "A dessert under 150" ordered Pani Puri: Genie
searched dish names for "dessert", which is a restaurant cuisine, found nothing
and picked something else. The prompt now says to search a kind of food by
cuisine, lists the cuisines, and forbids swapping in another kind of food. The
same cases then ordered Gulab Jamun, or said there is none and added nothing.

## Limitations

- Group orders work on the web app only, not through Genie or MCP, and payment is
  not split. A group closes after two hours.
- Suggestions are buttons on a new chat only; Genie does not use the weather when
  you type. Open-Meteo's free service is for non-commercial use.
- An assistant outside Twiggy shows its own confirmation. The server can require
  a preview and its confirmation id, but cannot prove a person agreed there.
- Genie can still get unclear requests wrong: "make it two" with two dishes in
  the cart changes one without asking.
- Six supplied intents cannot be met with the data, for example biryani in an
  open restaurant in Pune.
- Remembered preferences cannot be viewed or deleted.
- Rate limits are counted per server instance, so they are approximate.
- The content security policy blocks framing, not scripts.
- On the free model tier there are 500 requests a day for each Google project.
  Spare keys (`GOOGLE_API_KEY_2` to `_5`) and a backup model can be set.
- On the deployed site some MCP requests are still slow or time out. A probe of
  1,000 connection notices found no stall, but the longer runs did, and the
  cause is not known.
- Voice: each recording (at most 30 seconds) is sent to Sarvam and not stored by
  Twiggy. Genie's reply takes some seconds, it cannot be interrupted by talking
  over it, and a noisy room can stop it from noticing a pause. Order summaries and fixed messages stay in English.

## AI usage log

An AI coding assistant was used throughout. It wrote much of the code, tests and
documentation. I set the requirements, reviewed and approved the plans, merged the
pull requests and tried the deployed app.

| Stage | How AI helped | How it was checked |
|---|---|---|
| Planning | Proposed the design and broke the brief into issues | Plans approved before work started |
| Building | Wrote code and tests for each issue | Automated tests and pull request review, including CodeRabbit |
| Debugging | Traced failures, such as stalled MCP connections and deployment errors | Reproduced, then tested the fix |
| Evaluation | Wrote the evaluation runner and analysed failures | Results are saved under `evals/` |

The app itself uses AI too: Gemini models run Genie and Sarvam transcribes speech.

## Changing Python dependencies

Edit `requirements.in`, then in `apps/ai`:

```bash
pip-compile --generate-hashes --strip-extras -o requirements.txt requirements.in
```

```bash
pip-compile --generate-hashes --strip-extras --allow-unsafe -o requirements-dev.lock requirements-dev.in
```
