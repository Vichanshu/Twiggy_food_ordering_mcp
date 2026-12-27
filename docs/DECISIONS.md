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

## D13. Contracts first, shared by both languages (2026-12-25)
**Decision:** REST shapes are zod schemas and tool shapes are Pydantic models.
Both are tested against the same files in `contracts/mocks`, and tool inputs are
compared with the generated OpenAPI file. Unknown fields are refused.

Choices made while writing them:
- `POST /api/auth/tokens` is added (approved by the owner). Session cookie
  only; 32 random bytes; only the SHA-256 hash is stored.
- Setting a cart quantity to 0 removes the item; there is no delete endpoint.
- At most `MAX_ITEM_QUANTITY` (default 100) of one dish, to allow group
  orders. The web app enforces it, so it is configured in one place.
- Search filters and sorts before keeping 5 dishes per restaurant; the menu
  returns every eligible dish.
- Preview and placement accept a bearer token only, because a confirmation is
  bound to the `mcp` or `genie` channel.
- A chat button press names its question (D14).
- The evaluator endpoint answers 200; the brief names no status.
- A dish that is unsafe for the user returns `not_found`.
- `confirmation_used` errors also carry `order_id`.

**Why:** Web, MCP and backend can be built in parallel, and a change on one side
that breaks another fails a test. A dropped, misspelled allergen field would be
a safety failure, so it is an error instead.

## D14. Each approval question has a `question_id` (2026-12-25)
**Decision:** Consent and confirmation questions carry a `question_id`, and a
button press sends it instead of the cart version and total. The server keeps the
question and its binding, and claims it atomically when answered. Approved by the
owner. The rules are in `API.md`, "Approval questions".
**Why:** A replaced preview can have the same cart and total, so those values
could not tell an old Confirm button from a new one. All other checks stay, and
the MCP `place_order` input is unchanged.

## D15. Choices for evaluator compatibility (2026-12-25)
**Decision:** Approved by the owner; these override the issue texts where they
differ.
- Opening hours are stored but not enforced by default; `is_open` decides.
  Enforcement stays a setting (issue 4).
- Signup asks for `city` and `diet`. `/api/eval/token` is unchanged.
- `add_to_cart` adds 1 when `quantity` is left out; `set` still needs a number.
- Dishes from another city are still refused. City aliases are normalised
  (issues 4 and 6).
- The profile budget is a preference that warns. `max_total` is a hard limit.

**Why:** The automated evaluator must not fail on rules the problem statement
does not ask for. Hidden tests may run at any hour, and every profile needs a city
and diet.

## D16. Database design (2026-12-25)
**Decision:** As in `DATABASE.md`: composite foreign keys for ownership, checks
and one partial index in SQL, `snake_case` columns, one kept cart per user. MCP
and evaluator tokens do not expire; sessions last 7 days, Genie tokens 15 minutes.
**Why:** The database refuses cross-user and cross-restaurant records even if a
service has a bug.

## D17. Rule details (2026-12-25)
**Decision:** Approved by the owner. A Jain dish must be `veg_type` veg and
`jain_friendly`. Unknown diets and allergens, including `vegan`, are refused
with `validation_error`. City aliases are those in `ARCHITECTURE.md`; nearby
towns are not mapped.

**Why:** The data cannot show that a dish is free of something it does not
record, so guessing could harm someone. Requiring both Jain fields costs nothing
(all Jain-friendly dishes are veg) and stays safe if the data changes.

## D18. Own authentication, not an auth library (2026-12-25)
**Decision:** Approved by the owner. Email and password with Node's `scrypt`, and
opaque tokens in the existing `auth_tokens` table. Better Auth was considered and
not used. The cookie accepts only session tokens, the `Authorization` header only
MCP and Genie tokens. Changing city clears the saved address and coordinates
unless new ones are sent.

**Why:** A library brings its own tables, routes and response shapes, while the
schema and contracts were already agreed and tokens must be stored as hashes.
Revisit if social login, password reset, email verification or two-factor login
is needed.

## D19. Search and menu behaviour (2026-12-25)
**Decision:** Approved by the owner. As listed in `API.md` under "Restaurants and
dishes": only the profile's city is served (422 for searching another, 404 for
its restaurants and dishes), unsafe dishes are hidden and counted, closed
restaurants are visible only when asked for, and the budget filters are per dish.

**Why:** An empty list for another city would read as "no food there", and the
data has no basis for a total before quantities are chosen.

## D20. Cart restrictions are kept, never dropped (2026-12-25)
**Decision:** Approved by the owner. As listed in `API.md` under
`POST /api/cart/items`. Restrictions stated in a request are saved even when the
dish is refused. A new exclusion that conflicts with the cart is kept, voids
approvals and blocks additions; checkout must block too (issue 9). Profile
restrictions are never changed by a cart request.

**Why:** A silently discarded "no peanuts" could harm someone.

Two optional fields were added to `add_to_cart`, approved by the owner.
`reset` is the only way to clear order restrictions before an order is placed.
A refused reset keeps the old items and limits and saves nothing else, except
newly stated allergen exclusions, which void approvals (owner's rule: an allergy
is never dropped).
`max_eta_minutes` is stored on the cart (migration `20261225120000_cart_max_eta`).
Both limits change only when stated. No new error code was added: a delivery
limit is refused with `validation_error`.

**For issue 9:** preview and placement must check the whole cart with
`cartProblem` in `lib/cart.ts`, including the delivery limit.

**For issues 13 and 14:** Genie must send `reset` only after the user asks for a
new order.

## D21. Ordering behaviour (2026-12-25)
**Decision:** Approved by the owner. As listed in `API.md` under "Orders". The
internal endpoints claim the conversation's open approval question themselves,
so their inputs stay as agreed. The service key is read only by the web routes
that check it, and by Genie's server code later.

**Why:** An approval must answer one specific question that is still open, and
only our own service may say that a person agreed.

**Required of issues 13 and 14:** Genie must get the user's actual approval (a
button press or an exact "yes" on the open question) before it calls `approve`
and then places the order. The model can never call either by itself (D4).

**For issues 13 and 14:** create the approval question before calling these
endpoints, and do not mark it answered first: the endpoint does that. Never put
the service key in agent state, a prompt or a log.

**Limit:** for an external MCP client the server cannot tell whether a person or
its model acknowledged a total (D5).

## D22. Order status is a sped-up simulation (2026-12-26)
**Decision:** Approved by the owner. Status is derived from `placed_at` and
`cancelled_at` on the web server's clock, as listed in `API.md` under "Order
status". An order is delivered after seven minutes, unrelated to `eta_minutes`.

**Why:** A demo must finish in minutes, and nothing has to run in the background.

**Required of issues 13 and 14:** `cancel_order` accepts a Genie token and needs
no recorded approval, so Genie must get the user's explicit approval before it
calls it.

**Note:** changing `ORDER_STATUS_SECONDS` changes the status of existing orders.

## D23. How the MCP server runs tools (2026-12-26)
**Decision:** Approved by the owner. `TwiggyMCP` overrides FastMCP's
`list_tools` and `call_tool` and works from the models in `schemas.py`. Errors
are JSON text without structured content. A web app that cannot be reached is a
server error, not an invalid token.

**Why:** FastMCP's own tool functions silently drop unknown arguments, so a
misspelled `exclude_allergens` would be ignored, and it has no option to refuse
them. The official client validates structured content even on errors.

**Limit:** tool descriptions ask the client to get the user's approval, but the
server cannot enforce that for an external client (D5).

## D24. Both apps are deployed on Vercel (2026-12-26)
**Decision:** Approved by the owner. Two projects in `sin1`, deployed from
`main`; database migrations stay manual. The opening-hours check stays off.

**Why:** Free, and it does not sleep the way a free always-on host does. One
request may stream for up to 300 seconds, which suits MCP and chat replies.

**Limits:** the order status stream (issue 16) can outlast that, so the browser
must reconnect or poll. Rate limits are counted per instance. If start-up after
idle is too slow, or streaming fails, move the Python service to Render.

## D25. The first database became production; development has its own branch (2026-12-26)
**Decision:** Approved by the owner. The Neon branch used so far, `production`,
serves the deployed apps. A `dev` branch copied from it serves local work.

**Why:** It already had every migration and the dataset. Sharing one database
would let local testing, or a migration reset, damage the live site.

## D26. How the Genie agent works (2026-12-26)
**Decision:** Approved by the owner.
- Gemini 3.1 Flash-Lite, changeable with `GENIE_MODEL`.
- The model is not offered `place_order`, `cancel_order` or consent fields.
  Cancelling waits for the approval step of issue 14 (D22).
- `reset` is sent only if the user's latest message asks for a new order (D20).
- Stated limits are kept by code, so trimming the history cannot lose them.
- One reply at a time per chat; a second gets `rate_limited`.
- One chat screen with a "New chat" button (issue 15). Chats stay separate
  underneath; the cart is shared.

**Why:** Safety rules must not depend on the model or on a prompt, and a free
model tier has tight limits.

## D27. Non-veg can be allowed for one chat (2026-12-26)
**Decision:** Approved by the owner. A vegetarian, Jain or eggetarian user can
allow non-veg food for one Genie chat by answering yes to a fixed question.
- Code asks the question and reads the reply. The model cannot record a yes.
- The web app enforces it through `conversations.allow_nonveg`. The saved
  profile and allergies do not change.
- A diet limit saved on the cart is cleared, since it would refuse what was just
  allowed.
- MCP clients and the evaluator are unaffected. In other chats a non-veg dish
  left in the shared cart is refused at preview.

**Why:** Refusing outright is a poor answer to someone who means it. An explicit,
recorded yes keeps the choice the user's own.

## D28. Named allergens can be allowed for one chat (2026-12-26)
**Decision:** Approved by the owner, knowing it can lead to an allergic reaction.
A user can allow specific allergens in one Genie chat by answering yes to a
question that names them. It replaces "allergies have no exception" in D27.
- Only the named allergens are allowed; the others stay blocked. All of them are
  allowed only if the user asks for all, and each is listed in the question.
- A named dish that is hidden leads to a question about that dish's allergens.
- Code asks, reads the reply and labels risky dishes. The order preview warns too.
- The saved profile does not change. MCP clients and the evaluator are unaffected.

**Why:** The owner wants a user to be able to order a dish they ask for. Naming
the allergen and requiring a yes keeps that a deliberate choice.

## D29. How Genie orders and cancels (2026-12-26)
**Decision:** Approved by the owner.
- The model only previews or asks to cancel. Code writes the question, pauses the
  graph with `interrupt()`, reads the answer and makes the change.
- Approval is a button naming the waiting question, or a whole reply from a short
  list of phrases. Anything else drops the question.
- Questions are opened and closed by new internal endpoints that need the Genie
  token and the service key. They are bound to the user, chat and cart.
- The paused state keeps the confirmation id so that a restart can finish the
  order. It is never given to the model or shown in the chat.
- Cancelling has no question type in the schema, so its question lives only in
  the chat's saved state and is answered by typing.

**Why:** A model, or text it has read, must not be able to order or cancel.

## D30. The web screens (2026-12-26)
**Decision:** Approved by the owner.
- One chat on screen with "New chat", and no sidebar (D26).
- The model's text is streamed in `token` events. The event shape is unchanged.
  A chat with allergens allowed gets whole replies, label included (D28).
- The cart is polled every 5 seconds, which also shows changes made over MCP.
- MCP tokens are created on the profile page and never stored by the browser.
- Replies are shown as text. Only `**bold**` is formatted.
- Changing city empties the cart, because its restaurant cannot deliver there. The
  order's diet, allergen and limit restrictions stay. The header asks first.

**Why:** It uses the existing API, needs no new dependency and is easy to explain.


## D31. Live order status (2026-12-27)

- `GET /api/orders/{id}/events` reads the order every 3 seconds and sends it when
  the status changes. A stream lasts at most 50 seconds; the browser reconnects.
- While a stream is down the browser polls every 5 seconds.
- The chat lists recent orders every 5 seconds, so orders placed over MCP appear.
- At most 3 orders hold a stream at once, because browsers allow few connections
  to one site over HTTP/1.1. Older ones update from the list.

**Why:** status is worked out from time, so there is nothing to push from and no
message broker is needed. It behaves the same on Vercel and on one server.

## D32. How Genie is evaluated (2026-12-27)

- A new account per case, written straight to the database, because signup allows
  10 an hour and that limit stays. The script does not check its target: never
  give it a production database.
- Judged from the cart, orders and approvals against the dataset, not from the
  reply, except for clarifying and permission questions.
- Intents the data cannot meet are reported apart, not counted as passes.
- The regression tests stay model-free and separate.

## D33. Genie checks unclear choices before changing the cart (2026-12-27)

- A missing quantity, or "some", is one serving. "Any one" and "you pick" let Genie choose.
- A new dish that shares its name with another on the same menu is held back once, and the model
  is shown all of them. It then adds or asks. If a held dish is never added, code says so in the
  reply. A held call still saves what it restricts, so a new allergy is never lost.
- Code refuses one message changing several cart lines unless it says all or names each.
- Both live in Genie, so the public MCP contract is unchanged.

**Why:** the prompt alone added one of two same-named dishes and doubled a whole cart, and a search
does not always show both twins. Requiring the model to quote the user's words was tried and
dropped: it often left the quote out, and Genie refused to choose when told to. No list of request
phrases is used. The limit: after the one reminder, the choice rests on the model.

**Also:** a search matches a name holding every word of the query, in any order.

## D34. "My usual" and remembered tastes (2026-12-27)

**Decision:** Approved by the owner.

- The usual is the order placed most often among the latest 20: same restaurant, dishes and
  quantities. Cancelled orders do not count, and a tie goes to the latest.
- Code works it out and hands it to the model. Its dishes are added through the normal cart
  checks and still need a confirmation.
- Only lasting tastes the user states are remembered. The newest is listed first and wins.
- The profile's diet and allergies override both.

**Why:** counting in code is easy to explain and test, and needs no new table. Saved preferences
cannot yet be viewed or deleted.

## D35. Stay on Vercel; production hardening (2026-12-27)

**Decision:** Approved by the owner.

- The planned move to AWS is dropped. It would have helped little beyond the first database call.
- Every `/api` and `/mcp` request has an id, logged by both services. Logs hold the method, path,
  status and id, never the query, body or a token.
- The web app sends the usual security headers. Its content policy only blocks framing, plugins
  and foreign form targets; a script policy would need a per-request nonce.
- Bearer tokens are limited to 300 requests per user per minute. The count is per server
  instance, so it stops a runaway loop rather than enforcing an exact quota. A shared store was
  not added.

## D36. Spare keys and a backup model; reads retried once (2026-12-27)

**Decision:** Approved by the owner.

- Up to five Google keys, used in order when the one before is out of quota or refused.
- If no key of the main model answers, or the model is down, `gemini-3.5-flash-lite` is tried
  with the same keys. Both happen only before any of the reply is on screen.
- A read that gets no answer or a server error is tried once more, with 15 seconds for each try.
  Changes are never retried.

**Why:** the free quota is per project and model, and a second Gemini model needs no new
dependency or account. It does not help if all of Google's service is down.

**Limits:** every model call starts again with the first key, so a used-up one costs a moment
each time. Keys from one project share a quota. Using several free projects to get round the
limit may break Google's terms.

## D37. Hinglish, and voice through Sarvam (2026-12-27)

**Decision:** Approved by the owner.

- Genie replies in Hinglish to Hinglish. A few whole replies such as "haan order kar do" and
  "rehne do" count as yes or no. Anything longer is not an approval, as in English.
- Speech is turned into text by Sarvam (`saaras:v4`, Hindi in English letters), on the server.
- The text is put in the box, never sent by itself.
- Replies are read aloud by the browser.

**Why:** the browser's own speech recognition does not work everywhere, and using Gemini would
spend the same small quota Genie needs. Sarvam has its own credits and is built for Indian speech.

**Limits:** 10 recordings a minute and 100 a day per user, counted per server instance. The
words the code writes itself, such as the order summary, stay in English.

## D38. Voice mode: speech is sent by itself (2026-12-27)

**Decision:** Approved by the owner. Replaces the D37 rules that speech only fills the message box
and that reading aloud is a separate toggle.

- One button. Speech is sent after a pause, the reply is read aloud, and Genie listens again.
- A clear whole spoken yes places the order. The same code decides as for typed replies.
- "haan" may come before any approved phrase, and "haa" counts as "haan".
- No WebSocket: the loop runs in the browser over the existing endpoints.

**Why:** pressing record and then send did not feel like a conversation.

**Limits:** a misheard word could be taken as yes; the order and total are read out and stay on
screen, and there is no order without a preview.

## D39. Group orders are separate from personal carts (2026-12-27)

**Decision:** Approved by the owner.

- New tables only; no existing table changes. The personal cart and the eight MCP tools are
  unchanged.
- Each person needs an account, and their dishes are checked in code against their own profile.
- Only the owner previews, agrees above 2000 rupees and places. The order is the owner's.
- Who added what is kept in `group_items` and in the confirmation.
- Group orders are left out of the history Genie learns habits from (`personal_only`).
- At most six people; a group closes after two hours.

**Why:** putting group items in the personal cart would have changed the checks every existing
order path relies on.

**Limits:** no payment split, and friends use the group page rather than Genie.

## D40. Suggestions by time and weather are computed, not written by the model (2026-12-27)

**Decision:** Approved by the owner.

- One session endpoint and buttons on a new chat. Genie's prompt, the eight MCP tools and the
  evaluator are unchanged, and there is no migration or new dependency.
- Dish words per meal and weather are a small table in code; the dishes, prices and delivery
  times come from the database.
- Open-Meteo, free for non-commercial use. It is credited in the README only: the owner removed
  the line beside the suggestions, although its licence (CC BY 4.0) asks for credit where the data
  is shown.
- The suggestions appear when asked for, with a button, not by themselves.
- A tap sends an ordinary message that names the price and time, which tells apart two dishes of
  the same name.

**Why:** restrictions stay enforced in code and graded behaviour cannot change.

## D41. Code chooses the reply language (2026-12-27)

**Decision:** Genie replies in the language of the latest message. Code calls it Hinglish when it
holds a common Hindi word or Hindi script, and English otherwise, and tells the model which.

**Why:** the model answered English requests such as "chole bhature please" in Hinglish, even after
the instruction was made explicit.

**Limits:** a Hinglish message made only of words missing from the list is answered in English.
