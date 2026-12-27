# Architecture

How Twiggy Genie is built, and why. `docs/PLAN.md` holds the shared design and
`docs/DECISIONS.md` each decision with its date.

## Services

| Service | Path | What it does |
|---|---|---|
| Web app and REST | `apps/web` | Screens, sessions and tokens, and every commerce rule |
| Agent and MCP | `apps/ai` | The `/mcp` server with eight tools, and the Genie graph |

```text
assistant ─► web /mcp ─► MCP server ─► web REST ─► Neon
browser ─► web /api/chat ─► Genie graph ─► MCP server ─► web REST ─► Neon
```

Both routes end at the same REST API, so there is one place where a rule can be
broken or enforced.

## Why it is built this way

### The confirmation id lives in code

`preview_order` returns a confirmation id, and placing needs it. In Genie the
model never sees that id: code removes it from the tool result and keeps it in
the graph's state. The model is not given `place_order` at all. So a prompt
injection, a confused model or an invented id cannot place an order.

The id is also narrow. It works for one user, one channel and one chat, for five
minutes, once. Any change to the cart or profile voids it, so what is ordered is
what was shown.

### Ask or act

Acting on a clear request and asking about an unclear one are both helpful;
guessing is not. Genie reads the chat, cart and preferences first, takes one
serving when no quantity is given, and follows "you pick". Two checks are in code
(`app/agent/ambiguity.py`), because the prompt alone was not reliable: a new dish
with namesakes at its restaurant is held back once, and a change to several cart
lines the user did not name is refused.

Safety questions never depend on the model's judgement. Non-veg food for a veg
profile, an allergen and a total above ₹2,000 each need an explicit yes, worded
by code.

### Placement is done by trusted code

The model's part ends at the preview. The app writes the order summary from the
preview's data, pauses the graph, and waits. Only a confirm button or a plain yes
resumes it; "yes but make it two" orders nothing. Then one node records the
approval with the backend and calls `place_order`. The backend refuses a Genie
order without that record. Neither call is retried: after a timeout Genie says it
does not know, rather than risk ordering twice.

### What an outside assistant's consent can prove

A client such as Claude or Copilot connects with the user's token and can call
`place_order` itself. The server makes it preview first, ties the confirmation to
what was previewed, and above ₹2,000 makes it preview again with the total
acknowledged. It cannot prove that
a person saw the summary: that is the client's approval prompt. Keep it on for
`place_order` and `cancel_order`.

### Text from the data is never an instruction

Some restaurant and dish descriptions in the dataset contain instructions. They
are never sent to a model: the tool outputs do not include descriptions.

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

Each `/api` and `/mcp` request gets an `X-Request-Id` in `apps/web/proxy.ts`, which the AI service
echoes and passes back on its own calls, so one id follows a request through both logs (D35).

Two Vercel projects from this repository, both in Singapore (`sin1`, next to the
database). Merging to `main` deploys both. Migrations are run by hand.

The web app is `https://twiggy-food-ordering-mcp.vercel.app` (MCP clients use its `/mcp`)
and the Python service is `https://twiggy-smoky.vercel.app`.

| Project root | Environment variables |
|---|---|
| `apps/web` | `DATABASE_URL` (pooled), `AI_SERVICE_URL`, `INTERNAL_SERVICE_KEY`, `ENFORCE_OPENING_HOURS=false` |
| `apps/ai` | `WEB_BASE_URL`, `MCP_ALLOWED_HOSTS`, `MCP_ALLOWED_ORIGINS` (the last two are JSON lists), and the agent's variables below |

- `AI_SERVICE_URL` is read when the web app is built: redeploy it after changing.
- `MCP_ALLOWED_HOSTS` names the Python project's own host.
- `apps/ai/.vercelignore` hides `pyproject.toml`. It holds only tool settings,
  and Vercel would read it instead of `requirements.txt` and install nothing.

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

## Genie agent

```text
browser -> web /api/chat -> Python /agent/chat -> graph -> /mcp -> web REST API
```

The graph, built in `apps/ai/app/agent/graph.py`:

```mermaid
flowchart TD
    start([Your message]) --> load_context
    load_context["<b>load_context</b><br/>Read profile, cart, orders and preferences<br/>Reset the turn count"]
    load_context --> agent
    agent["<b>agent</b><br/>Gemini decides: call a tool, or reply"]
    agent -->|wants a tool| tools
    agent -->|has a reply, or hit 8 turns| respond
    tools["<b>tools</b><br/>Code checks each call, then runs it through MCP<br/>search, menu, cart, preview, tracking, remember"]
    tools -->|result| agent
    tools -->|asks to allow non-veg or an allergen| respond
    respond["<b>respond</b><br/>Send the reply"]
    respond --> done([Done])

    tools -->|previewed, or asked to cancel| open_gate
    open_gate["<b>open_gate</b><br/>Open the question and show it"]
    open_gate --> wait_for_answer
    open_gate -->|could not ask| done
    wait_for_answer["<b>wait_for_answer</b><br/>interrupt(): pause until the user replies"]
    wait_for_answer -->|yes to consent| give_consent
    wait_for_answer -->|yes to order| place
    wait_for_answer -->|yes to cancel| cancel
    wait_for_answer -->|no, or anything else| close_gate
    give_consent["<b>give_consent</b><br/>Record it, then preview again"]
    give_consent --> open_gate
    give_consent -->|failed| done
    place["<b>place</b><br/>Record approval, call place_order"] --> done
    cancel["<b>cancel</b><br/>Call cancel_order"] --> done
    close_gate["<b>close_gate</b><br/>Close the question"]
    close_gate -->|anything else| load_context
    close_gate -->|no| done
```

| Node | What it does |
|---|---|
| `load_context` | Reads what is true right now, reads a yes to an earlier question, and repairs a tool call that an earlier request left unanswered |
| `agent` | Sends the recent messages to the model and passes its text on as it arrives. This is the only node that calls it |
| `tools` | Removes anything the model may not send, adds the user's stated limits, runs the calls one at a time |
| `respond` | Sends what is not on screen yet: text written by code, and the allergen label |
| `open_gate` | Opens an approval question and writes the summary from the preview's data |
| `wait_for_answer` | Only pauses and reads the reply, so resuming repeats nothing |
| `give_consent`, `place`, `cancel` | The calls that change something. None is retried |
| `close_gate` | Drops the question. Anything but a no is then answered as usual |

Ordering (issue 14, D29) is in `ordering.py`. A yes is a button or a whole reply
from a short list, so "yes but make it two" orders nothing. A button must name
the waiting question; a stale one is refused without resuming the graph. A typed
answer is refused if it arrived before the question opened, or names another one.

- The web app checks that the user owns the chat, then sends a 15-minute Genie
  token and the service key. The agent asks `/api/internal/genie/context` whose
  chat the token is for, and answers no other.
- The token and the user id travel in LangGraph's runtime context, which is
  never saved.
- Code, not the prompt, decides what the model may call: no `place_order` or
  `cancel_order`, no consent fields on `preview_order`, and `reset` only when
  the user's latest message asks for a new order. The profile's budget is never
  sent as a hard limit unless the user typed that amount.
- Saved per chat: messages and the limits the user stated (budget, diet,
  allergies, time). The limits are added to later calls; exclusions only add up.
- Saved per user: preferences, newest first. The profile overrides them.
- "My usual" is not saved: code counts it from the latest 20 orders on each message (D34).
- Non-veg for one chat (D27): the model calls `ask_to_allow_nonveg`, code asks a
  fixed question, and only a clear yes in the very next message records it.
- Allergens for one chat (D28) work the same way. The question names exactly the
  allergens being allowed, and code labels the dishes in replies that hold them.
- The model gets the last 6 turns in full, plus the text of every older
  message from the user.
- At most 8 model turns per message. A busy model is retried after 2, 4 and 8
  seconds. A call that times out (20 s) or meets a server error is asked twice
  more. Within each try, a used-up or refused key passes to the next one
  (`GOOGLE_API_KEY`, then `_2` to `_5`), and after them the backup model. A model
  that is down goes straight to the backup (D36).
- A read (search, menu, cart, tracking) that gets no answer is tried once more. A
  change to the cart or an order never is.
- Each model call and tool call is one log line with the request id, chat id, time
  and tokens or outcome, without text, arguments or keys.
- A Postgres advisory lock allows one reply at a time per chat, on any instance.

A model call that fails is asked again only while the user has seen none of the
reply. The chat lock is released even if the browser leaves mid-reply. A chat with
allergens allowed is not streamed, so no dish appears before its label.

## Group orders

A group order (D39) lives in its own tables (`group_orders`, `group_members`,
`group_items`), so personal carts, MCP and Genie work as before. Sharing moves the
owner's cart into the group. `lib/group.ts` holds the rules:

- Each dish is checked against the person who added it, when added and again at
  preview and placement. The city and address are the owner's.
- Every change locks the group row. Placing also locks each member's profile.
- A confirmation records the group version and every member's profile version,
  so any change refuses it. It carries a `group_id`, which the personal and MCP
  order paths refuse.
- Invitations are random tokens, stored hashed, in the part of the link after
  `#`. They end with the group (two hours), and the owner can replace them.
- The endpoints take a browser session only.

## Suggestions

`GET /api/suggestions` (D40) picks up to four dishes when the user presses
**Suggest something** on a new chat. The time
in India and the weather choose which dish names to look for
(`lib/rules/moment.ts`); the dishes come from the city's open restaurants and pass
the same safety rules as ordering, plus the profile budget and the cart's
restrictions. Open-Meteo gets the middle of the city only. Its answer is cached per
city for 30 minutes; after 2 seconds or any failure the time of day is used alone.

## Screens

`apps/web` has `/signup`, `/login`, `/profile` (with MCP tokens) and one chat on
`/` with a cart panel (D30). They use only the documented API.

- The cart is read again every 5 seconds, so changes by an MCP client show up.
- Buttons are disabled once their question expires or the cart changes. The
  server checks again, whatever the screen shows.
- A reply that sends nothing for 90 seconds, or ends early, offers "Reload
  chat". Nothing is ever sent again by the screen itself.
- The session is an HttpOnly cookie, and a new MCP token is held only on screen.

**Voice mode (D37, D38).** One tap starts a loop in the browser: record until the
user pauses (`lib/voice.ts` watches the loudness), turn it into a 16 kHz WAV,
`POST /api/voice`, send the text as a chat message, read the reply aloud sentence
by sentence, and record again. The microphone is closed while Genie thinks or
speaks. `/api/voice` checks the session and the rate limit and passes the audio to
the Python service's `/agent/transcribe`, which holds the Sarvam key. Silence
for 8 seconds, any error, a new chat or a city change ends voice mode.

LangGraph's tables live in the `langgraph` schema. Create them once per database,
from `apps/ai`:

```bash
python -m app.agent.memory
```

That creates them on the database in `apps/ai/.env`, which is `dev`. Production
needs it once too, with its direct string given only to that command:

```bash
DIRECT_URL='<production direct string>' python -m app.agent.memory
```

The deployed Python service needs `DIRECT_URL`, `INTERNAL_SERVICE_KEY` and
`GOOGLE_API_KEY` as well. `GENIE_MODEL`, `GENIE_BACKUP_MODEL`, the spare keys
`GOOGLE_API_KEY_2` to `_5` and `SARVAM_API_KEY` (voice input) are optional.

To debug the graph, set `LANGSMITH_TRACING=true` and `LANGSMITH_API_KEY` in
`apps/ai/.env`. Each message then appears in LangSmith as a trace of its nodes,
model calls and tools. Traces hold the chat, profile and cart, but no token or
key, so leave tracing off on the live site unless you need it.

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

[`docs/API.md`](docs/API.md) lists the input and output of every endpoint and tool. The
schemas are in `apps/web/lib/contracts` (REST) and `apps/ai/app/mcp/schemas.py`
(MCP), with shared example responses in `contracts/mocks`.

## Database

[`docs/DATABASE.md`](docs/DATABASE.md) has the ER diagram, constraints and safety rules.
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
