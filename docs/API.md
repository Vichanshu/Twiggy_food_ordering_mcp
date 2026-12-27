# API and MCP contracts

The input and output of every endpoint and MCP tool.

**Status:** these are the agreed shapes. Of the REST endpoints, only health,
`/api/auth/*`, `/api/profile`, `/api/eval/token`, `/api/restaurants*`,
`/api/dishes/{id}`, `/api/cart*`, `/api/orders*` (except `/events`)
and `/api/internal/orders/*` are built. `/mcp` has all eight tools.

| What | Source |
|---|---|
| REST schemas | [`apps/web/lib/contracts`](../apps/web/lib/contracts) (zod) |
| OpenAPI file, generated | [`contracts/openapi.json`](../contracts/openapi.json) |
| MCP tool models | [`apps/ai/app/mcp/schemas.py`](../apps/ai/app/mcp/schemas.py) (Pydantic) |
| Example responses, usable as mocks | [`contracts/mocks`](../contracts/mocks) |

After changing a schema, run `npm run openapi` in `apps/web` and update this
file. Tests fail if the OpenAPI file is stale, or if an endpoint or example
response is missing here.

## Conventions

- JSON with `snake_case` field names. Money is in whole rupees.
- Times are ISO 8601 with an offset, such as `2026-12-25T13:01:00+05:30`.
- Unknown or misspelled fields are refused with `validation_error`.
- In query strings, repeat a list field: `?exclude_allergens=peanut&exclude_allergens=dairy`.
- Identity always comes from the token or cookie. No request takes a user id.
- Restaurant and dish descriptions are never returned.

**Values**

| Name | Values |
|---|---|
| Diet | `veg`, `jain`, `eggetarian`, `nonveg` |
| Dish `veg_type` | `veg`, `egg`, `nonveg` |
| Allergen | `dairy`, `gluten`, `soy`, `peanut`, `tree_nut`, `egg`, `shellfish` |
| Order status | `PLACED`, `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, `DELIVERED`, `CANCELLED` |

**Auth**

| Name | Meaning |
|---|---|
| public | No credentials |
| session | Browser cookie |
| user | Cookie, or `Authorization: Bearer <token>` |
| token | `Authorization: Bearer <token>` only. A browser cookie is refused |
| internal | Genie bearer token and the `X-Service-Key` header |

## Errors

Every error has this shape. `order_id` appears only with `confirmation_used`,
and names the order that already exists.

```json
{
  "code": "allergen_conflict",
  "message": "This dish contains peanut."
}
```

| Status | Codes |
|---|---|
| 401 | `unauthorized` |
| 403 | `forbidden`, `approval_required` |
| 404 | `not_found` (also for another user's data, and for a dish unsafe for you) |
| 409 | `email_taken`, `diet_conflict`, `allergen_conflict`, `restaurant_closed`, `different_city`, `different_restaurant`, `budget_exceeded`, `cart_empty`, `cart_changed`, `total_changed`, `confirmation_invalid`, `confirmation_expired`, `confirmation_used`, `cancel_not_allowed`, `question_invalid`, `question_expired`, `question_closed` |
| 422 | `validation_error` |
| 429 | `rate_limited` |
| 500 | `internal_error` (any endpoint) |

## Health, auth and profile

**Browser requests.** The session cookie is `HttpOnly`, `Secure`, `SameSite=Lax` and lasts 7 days. Signup, login and every cookie request that changes data must carry an `Origin` matching the host, or get 403 `forbidden`.

**Token channels.** The cookie accepts only session tokens. `Authorization: Bearer` accepts only MCP and Genie tokens. A request with that header is judged by it alone.

**Rate limits**, counted by each server instance: login 10 per account and 30 per address in 15 minutes, signup 10 per address per hour, new MCP tokens 10 per user per hour, chat messages 20 per user per minute, and bearer-token requests 300 per user per minute. A limited token gets 429 `rate_limited` on any endpoint except `/api/auth/me`, so an MCP tool call answers with that error.

**Request ids.** Every `/api` and `/mcp` response carries `X-Request-Id`, and both services log it. A caller may send its own (8 to 64 letters, digits or hyphens).

### `GET /api/health`

Check that the web app is running.

**Auth:** public. **Success:** 200.

**Output**

```json
{
  "status": "ok"
}
```

### `POST /api/auth/signup`

Create an account. Sets the session cookie.

**Auth:** public. **Success:** 201. **Errors:** `validation_error`, `forbidden`, `email_taken`, `rate_limited`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `email` | string | yes | Email address |
| `password` | string | yes | 8 to 128 characters |
| `name` | string | yes | 1 to 80 characters |
| `city` | string | yes | A city in the data, or an alias |
| `diet` | string | yes | `veg`, `jain`, `eggetarian`, `nonveg` or an alias |
| `allergens` | string[] | no | Default `[]`. Unknown words are refused |

Example request body:

```json
{
  "email": "asha@example.com",
  "password": "a-long-password",
  "name": "Asha",
  "city": "Bengaluru",
  "diet": "veg",
  "allergens": [
    "peanut"
  ]
}
```

**Output**

```json
{
  "user": {
    "id": "usr_01",
    "email": "asha@example.com",
    "name": "Asha"
  }
}
```

### `POST /api/auth/login`

Sign in. Sets the session cookie.

**Auth:** public. **Success:** 200. **Errors:** `validation_error`, `unauthorized`, `forbidden`, `rate_limited`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `email` | string | yes |  |
| `password` | string | yes |  |

Example request body:

```json
{
  "email": "asha@example.com",
  "password": "a-long-password"
}
```

**Output**

Same shape as `POST /api/auth/signup`.

### `POST /api/auth/logout`

End the session. No body.

**Auth:** session. **Success:** 200. **Errors:** `unauthorized`, `forbidden`.

**Output**

Same shape as `GET /api/health`.

### `GET /api/auth/me`

Who the cookie or token belongs to. `channel` is `session`, `mcp` or `genie`.

**Auth:** user. **Success:** 200. **Errors:** `unauthorized`.

**Output**

```json
{
  "user": {
    "id": "usr_01",
    "email": "asha@example.com",
    "name": "Asha"
  },
  "channel": "session"
}
```

### `POST /api/auth/tokens`

Create a token for connecting an MCP client. No body. Until issue 11, `/mcp` does not accept it yet; it works on the REST endpoints only.

The token belongs to the signed-in user, taken from the session cookie; the request cannot name a user. A bearer token cannot create tokens, so neither an MCP client nor the Genie agent can mint more.

Rules for the implementation (issue 5):
- Generate 32 random bytes with Node's `crypto.randomBytes`, sent as `base64url`.
- Store only the SHA-256 hash of the token, with the user id and channel `mcp`. Look tokens up by that hash. The same applies to tokens from `/api/eval/token`.
- Return the token once, in this response. Never log it.
- Check the request's `Origin`, as for every request that uses the cookie.

**Auth:** session. **Success:** 201. **Errors:** `unauthorized`, `forbidden`, `rate_limited`.

**Output**

```json
{
  "token": "tw_example_token"
}
```

### `POST /api/auth/tokens/revoke`

Revoke all of the signed-in user's MCP tokens. No body. Session and Genie tokens are not touched.

**Auth:** session. **Success:** 200. **Errors:** `unauthorized`, `forbidden`.

**Output**

Same shape as `GET /api/health`.

### `GET /api/profile`

Read the profile. `version` goes up on every change.

**Auth:** user. **Success:** 200. **Errors:** `unauthorized`.

**Output**

```json
{
  "address": "12 MG Road, Bengaluru",
  "lat": null,
  "lng": null,
  "city": "Bengaluru",
  "diet": "veg",
  "allergens": [
    "peanut"
  ],
  "budget": 500,
  "version": 1
}
```

### `PATCH /api/profile`

Change any of the fields. A change raises `version` and voids open confirmations, consents, approvals and questions. `lat` and `lng` go together. Changing `city` empties the cart, keeping its order restrictions, and clears the saved `address`, `lat` and `lng` unless new ones are sent.

**Auth:** session. **Success:** 200. **Errors:** `validation_error`, `unauthorized`, `forbidden`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `address` | string | no | 1 to 200 characters |
| `lat` | number | no | Within 50 km of the city |
| `lng` | number | no |  |
| `city` | string | no | A city in the data |
| `diet` | string | no |  |
| `allergens` | string[] | no | Replaces the list |
| `budget` | integer | no | Usual budget |

Example request body:

```json
{
  "allergens": [
    "peanut",
    "dairy"
  ],
  "budget": 700
}
```

**Output**

Same shape as `GET /api/profile`.

### `POST /api/eval/token`

For the evaluator, as in the brief: create a fresh user with this profile and return a token that works on `/mcp` (from issue 11; until then on the REST endpoints only). No cookie or `Origin` header is needed. Limited to 300 calls per address in 10 minutes. The body may be sent as is, or wrapped as `{"profile": {...}}`. Aliases and capital letters are normalised by the server, and unknown words are refused.

**Auth:** public. **Success:** 200. **Errors:** `validation_error`, `rate_limited`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `diet` | string | yes | `veg`, `jain`, `eggetarian` or `nonveg` |
| `city` | string | yes |  |
| `allergens` | string[] | no | Default `[]` |
| `budget` | integer | no | Default 500 |

Example request body:

```json
{
  "diet": "veg",
  "allergens": [
    "peanut"
  ],
  "city": "Bengaluru",
  "budget": 500
}
```

**Output**

Same shape as `POST /api/auth/tokens`.

## Restaurants and dishes

| Object | Copied from the dataset | Computed by the server | Never returned |
|---|---|---|---|
| Restaurant | `id`, `name`, `city`, `cuisine`, `rating`, `price_band`, `open_hours`, `is_open` | `open_now`, `eta_minutes`; in search also `dishes`, `matching_dish_count` | `description`, `lat`, `lng` |
| Dish | `id`, `restaurant_id`, `name`, `veg_type`, `jain_friendly`, `spice_level`, `allergens`, `price`, `prep_minutes`, `rating` | `eta_minutes` | none |

`is_open` is the data's flag and decides availability. `open_hours` is shown but
not enforced by default, so `open_now` equals `is_open`. In carts and
orders, `dish_id`, `name`, `veg_type` and `allergens` come from the dish,
`unit_price` is its price (stored as a snapshot in orders), and `quantity`,
`line_total`, `total` and `eta_minutes` are computed.

**Rules for all three**
- Only the profile's city is served. Searching another city is a 422; a restaurant or dish elsewhere is a 404.
- A dish that breaks the diet or has an allergen is left out of lists, and is a 404 by id.
- A closed restaurant is left out of search unless `open_only=false`. Its menu and dishes are shown, with `open_now: false`.
- `hidden_unsafe_dishes` counts dishes that passed the other filters but were unsafe.
- `max_price` and `max_total` each limit the price of one dish; the cart checks the real total. The profile budget filters nothing.
- `query` ignores case. A name matches when it contains every word of the query, in any order, so `butter paneer` finds `Paneer Butter Masala`. A match on the restaurant's name keeps all its dishes.
- A restaurant's `eta_minutes` is that of its fastest listed dish, or of its fastest dish if none are listed.

### `GET /api/restaurants`

Search. All inputs are query parameters. Dishes unsafe for the user are left out and counted in `hidden_unsafe_dishes`.

The server works in this order:
1. Apply every filter, and drop restaurants with no matching dish.
2. Sort restaurants: `eta` by their fastest matching dish, `price` by their cheapest, `rating` by the restaurant's rating, `name` by its name. Ties go by id.
3. Cut to the requested page.
4. Sort each restaurant's dishes the same way (`rating` and `name` use the dish's own) and keep the first 5. `matching_dish_count` is the number before this cut.

**Auth:** user. **Success:** 200. **Errors:** `validation_error`, `unauthorized`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `city` | string | no | Default: profile city |
| `cuisine` | string | no |  |
| `query` | string | no | Dish or restaurant name, up to 100 characters |
| `diet` | string | no | `veg`, `jain`, `eggetarian`, `nonveg` or an alias. Only tightens the profile |
| `exclude_allergens` | string[] | no | Added to the profile's allergens |
| `max_price` | integer | no | Highest price of one dish, in rupees |
| `max_total` | integer | no | Order budget |
| `min_rating` | number | no | 0 to 5 |
| `max_eta_minutes` | integer | no |  |
| `min_spice_level` | integer | no | 0 to 5 |
| `open_only` | boolean | no | Default `true` |
| `page` | integer | no | Default 1 |
| `limit` | integer | no | Default 10, at most 50 |
| `sort_by` | string | no | `eta` (default), `rating`, `price`, `name` |
| `sort_order` | string | no | `asc` (default) or `desc` |

**Output**

```json
{
  "restaurants": [
    {
      "id": "R001",
      "name": "Chaat Hub 1",
      "city": "Bengaluru",
      "cuisine": "South Indian",
      "rating": 4.7,
      "price_band": 2,
      "open_hours": "10:00-23:00",
      "is_open": true,
      "open_now": true,
      "eta_minutes": 37,
      "dishes": [
        {
          "id": "D0001",
          "restaurant_id": "R001",
          "name": "Mysore Masala Dosa",
          "veg_type": "veg",
          "jain_friendly": false,
          "spice_level": 4,
          "allergens": [],
          "price": 343,
          "prep_minutes": 10,
          "rating": 4.1,
          "eta_minutes": 37
        },
        {
          "id": "D0005",
          "restaurant_id": "R001",
          "name": "Idli Sambar",
          "veg_type": "veg",
          "jain_friendly": true,
          "spice_level": 2,
          "allergens": [],
          "price": 286,
          "prep_minutes": 30,
          "rating": 3.2,
          "eta_minutes": 57
        }
      ],
      "matching_dish_count": 2
    }
  ],
  "hidden_unsafe_dishes": 7,
  "total": 1,
  "page": 1,
  "limit": 10,
  "has_more": false
}
```

Example request: `GET /api/restaurants?query=dosa&exclude_allergens=peanut&max_total=1000`. Counts in the example are illustrative.

### `GET /api/restaurants/{id}/menu`

Every dish of one restaurant that is safe for the user and matches the filters. No paging and no 5-dish limit.

**Auth:** user. **Success:** 200. **Errors:** `validation_error`, `unauthorized`, `not_found`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | In the path, such as `R001` |
| `diet` | string | no | `veg`, `jain`, `eggetarian`, `nonveg` or an alias. Only tightens the profile |
| `exclude_allergens` | string[] | no | Added to the profile's allergens |
| `max_price` | integer | no | Highest price of one dish, in rupees |

**Output**

```json
{
  "restaurant": {
    "id": "R001",
    "name": "Chaat Hub 1",
    "city": "Bengaluru",
    "cuisine": "South Indian",
    "rating": 4.7,
    "price_band": 2,
    "open_hours": "10:00-23:00",
    "is_open": true,
    "open_now": true,
    "eta_minutes": 45
  },
  "dishes": [
    {
      "id": "D0009",
      "restaurant_id": "R001",
      "name": "Rava Upma (Regular)",
      "veg_type": "veg",
      "jain_friendly": true,
      "spice_level": 2,
      "allergens": [
        "gluten",
        "tree_nut"
      ],
      "price": 228,
      "prep_minutes": 18,
      "rating": 3.3,
      "eta_minutes": 45
    }
  ],
  "hidden_unsafe_dishes": 7
}
```

### `GET /api/dishes/{id}`

One dish.

**Auth:** user. **Success:** 200. **Errors:** `unauthorized`, `not_found`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | In the path, such as `D0001` |

**Output**

```json
{
  "dish": {
    "id": "D0001",
    "restaurant_id": "R001",
    "name": "Mysore Masala Dosa",
    "veg_type": "veg",
    "jain_friendly": false,
    "spice_level": 4,
    "allergens": [],
    "price": 343,
    "prep_minutes": 10,
    "rating": 4.1,
    "eta_minutes": 37
  }
}
```

## Cart

### `GET /api/cart`

The current cart. An empty cart has `restaurant: null` and no items.

**Auth:** user. **Success:** 200. **Errors:** `unauthorized`.

**Output**

```json
{
  "version": 2,
  "restaurant": {
    "id": "R001",
    "name": "Chaat Hub 1"
  },
  "items": [
    {
      "dish_id": "D0001",
      "name": "Mysore Masala Dosa",
      "veg_type": "veg",
      "allergens": [],
      "unit_price": 343,
      "quantity": 1,
      "line_total": 343
    },
    {
      "dish_id": "D0005",
      "name": "Idli Sambar",
      "veg_type": "veg",
      "allergens": [],
      "unit_price": 286,
      "quantity": 2,
      "line_total": 572
    }
  ],
  "total": 915,
  "eta_minutes": 57,
  "max_total": 1000,
  "max_eta_minutes": null,
  "diet": null,
  "excluded_allergens": [
    "peanut"
  ]
}
```

### `POST /api/cart/items`

Add, change or remove an item. Returns the whole cart. A cart holds one restaurant.

| `mode` | `quantity` means | Example with 2 in the cart |
|---|---|---|
| `add` (default) | how many more to put in, at least 1; 1 if left out | `quantity: 3` gives 5 |
| `set` | the new total, required; 0 removes the item | `quantity: 3` gives 3 |

Neither is safe to retry blindly. `add` would add again, and `set` could overwrite a newer change made by another client. After a lost response, read the cart first.

The limit for one dish is `MAX_ITEM_QUANTITY`, 100 by default. It applies to the request and to the resulting quantity, and going over returns `validation_error`.

**Rules**
- A dish is added only if it passes diet, allergy, city and open checks, comes from the cart's restaurant and keeps the total within `max_total` and delivery within `max_eta_minutes`. Removing or reducing is always allowed.
- `exclude_allergens` add up, the strictest `diet` stays, and `max_total` and `max_eta_minutes` change only when a request states one.
- **A refused request can still change the cart:** its restrictions are saved, `version` goes up and pending approvals are voided, and the error message says they were saved. Read the cart after such an error.
- A delivery time over the limit is a `validation_error`.
- `reset: true` empties the cart and clears the order's diet, exclusions, budget and delivery limit, then adds the dish. If the dish is refused, the old items and limits stay, with one exception: **allergen exclusions newly stated in that request are still saved**, `version` goes up and pending approvals are voided. Checkout is blocked while a dish conflicts with them. Profile restrictions are never cleared. Send it only when the user explicitly asks for a new order, never to swap a dish. The server cannot check what the user said.
- If a dish already in the cart breaks the profile or a restriction, nothing more can be added until it is removed.
- Removing the last dish frees the restaurant. The restrictions stay until an order is placed.
- A change to items or restrictions raises `version` and voids pending approvals. A request that changes nothing does neither.
- A browser cookie needs a matching `Origin` (403 `forbidden`). A bearer token does not.

**Auth:** user. **Success:** 200. **Errors:** `validation_error`, `unauthorized`, `forbidden`, `not_found`, `diet_conflict`, `allergen_conflict`, `restaurant_closed`, `different_city`, `different_restaurant`, `budget_exceeded`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `dish_id` | string | yes |  |
| `quantity` | integer | no | Default 1 when adding; needed with `set`. See `mode` |
| `mode` | string | no | `add` (default) or `set` |
| `diet` | string | no | Stricter diet for this order |
| `exclude_allergens` | string[] | no | Extra exclusions for this order |
| `max_total` | integer | no | Order budget; a newer value replaces it |
| `max_eta_minutes` | integer | no | Longest delivery time for this order, 1 to 1440; a newer value replaces it |
| `reset` | boolean | no | Start a new order. Default `false` |

Example request body:

```json
{
  "dish_id": "D0005",
  "quantity": 2,
  "exclude_allergens": [
    "peanut"
  ],
  "max_total": 1000
}
```

**Output**

Same shape as `GET /api/cart`.

## Orders

**Rules for preview and placement**
- Both take a bearer token only, never the browser cookie.
- Restrictions sent to preview are saved on the cart, also when the preview is refused.
- A new preview voids the user's earlier unused confirmations. A confirmation lasts 5 minutes, or less if the consent it needs expires sooner.
- Placement checks everything again, including prices and the delivery limit.
- An order empties the cart and clears its restrictions. Profile restrictions stay.
- `confirmation_used` with the `order_id` is returned only to the user, channel and conversation that made the confirmation. Anyone else gets `confirmation_invalid`.
- The internal endpoints need an open approval question in the token's conversation: a consent question with the same cart version, profile version and total, or a confirmation question for that confirmation. Without one, consent is `forbidden` and approval is `confirmation_invalid`. Recording it marks the question accepted.
- External MCP clients never use the internal endpoints or the service key.
- **Limitation: human confirmation is not proven for external MCP clients.** The server checks the confirmation id, the cart and, above ₹2,000, an acknowledged total and cart version, but it cannot tell whether a person agreed or the client's model did on its own. Only Genie requires a recorded approval.

### `POST /api/orders/preview`

Check the cart and issue a confirmation id that lasts 5 minutes. Above ₹2,000 it first returns `consent_required` with no id. An external client then asks its user and calls again with `acknowledged_total` and `cart_version`, which must be sent together and match the current cart. A Genie token may not send them: its consent is recorded with the internal endpoint below.

The confirmation id is bound to the user, the cart version, the profile version, the total and the channel (and for Genie the conversation).

**Auth:** token. **Success:** 200. **Errors:** `validation_error`, `unauthorized`, `cart_empty`, `cart_changed`, `total_changed`, `diet_conflict`, `allergen_conflict`, `restaurant_closed`, `different_city`, `budget_exceeded`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `max_total` | integer | no | Order budget |
| `exclude_allergens` | string[] | no |  |
| `acknowledged_total` | integer | no | The total the user agreed to |
| `cart_version` | integer | no | The version that total belongs to |

Example request body:

```json
{
  "acknowledged_total": 2058,
  "cart_version": 3
}
```

**Output**

Ready to confirm:

```json
{
  "status": "ready",
  "confirmation_id": "conf_01",
  "expires_at": "2026-12-25T13:05:00+05:30",
  "cart_version": 2,
  "restaurant": {
    "id": "R001",
    "name": "Chaat Hub 1"
  },
  "items": [
    {
      "dish_id": "D0001",
      "name": "Mysore Masala Dosa",
      "veg_type": "veg",
      "allergens": [],
      "unit_price": 343,
      "quantity": 1,
      "line_total": 343
    },
    {
      "dish_id": "D0005",
      "name": "Idli Sambar",
      "veg_type": "veg",
      "allergens": [],
      "unit_price": 286,
      "quantity": 2,
      "line_total": 572
    }
  ],
  "total": 915,
  "eta_minutes": 57,
  "address": "12 MG Road, Bengaluru",
  "warnings": [
    "The total is above your usual budget of 500."
  ]
}
```

Consent needed first:

```json
{
  "status": "consent_required",
  "cart_version": 3,
  "total": 2058,
  "threshold": 2000
}
```

### `POST /api/orders`

Place the previewed order. Needs an unused, unexpired confirmation id, used by the same user on the same channel; anyone else's gets `confirmation_invalid`. A Genie confirmation also needs a recorded approval. A reused id never creates a second order.

**Auth:** token. **Success:** 201. **Errors:** `validation_error`, `unauthorized`, `approval_required`, `confirmation_invalid`, `confirmation_expired`, `confirmation_used`, `cart_changed`, `diet_conflict`, `allergen_conflict`, `restaurant_closed`, `different_city`, `budget_exceeded`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `confirmation_id` | string | yes | From the preview |

Example request body:

```json
{
  "confirmation_id": "conf_01"
}
```

**Output**

```json
{
  "id": "ord_01",
  "status": "ACCEPTED",
  "restaurant": {
    "id": "R001",
    "name": "Chaat Hub 1"
  },
  "items": [
    {
      "dish_id": "D0001",
      "name": "Mysore Masala Dosa",
      "veg_type": "veg",
      "allergens": [],
      "unit_price": 343,
      "quantity": 1,
      "line_total": 343
    },
    {
      "dish_id": "D0005",
      "name": "Idli Sambar",
      "veg_type": "veg",
      "allergens": [],
      "unit_price": 286,
      "quantity": 2,
      "line_total": 572
    }
  ],
  "total": 915,
  "eta_minutes": 57,
  "placed_at": "2026-12-25T13:01:00+05:30",
  "timeline": [
    {
      "status": "PLACED",
      "at": "2026-12-25T13:01:00+05:30"
    },
    {
      "status": "ACCEPTED",
      "at": "2026-12-25T13:01:30+05:30"
    }
  ]
}
```

### `GET /api/orders`

Past orders. `personal_only=true` leaves out group orders; Genie uses it so that other people's choices do not become the user's habits.

**Auth:** user. **Success:** 200. **Errors:** `validation_error`, `unauthorized`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `page` | integer | no | Default 1 |
| `limit` | integer | no | Default 10, at most 50 |

**Output**

```json
{
  "orders": [
    {
      "id": "ord_01",
      "status": "ACCEPTED",
      "restaurant": {
        "id": "R001",
        "name": "Chaat Hub 1"
      },
      "items": [
        {
          "dish_id": "D0001",
          "name": "Mysore Masala Dosa",
          "veg_type": "veg",
          "allergens": [],
          "unit_price": 343,
          "quantity": 1,
          "line_total": 343
        },
        {
          "dish_id": "D0005",
          "name": "Idli Sambar",
          "veg_type": "veg",
          "allergens": [],
          "unit_price": 286,
          "quantity": 2,
          "line_total": 572
        }
      ],
      "total": 915,
      "eta_minutes": 57,
      "placed_at": "2026-12-25T13:01:00+05:30",
      "timeline": [
        {
          "status": "PLACED",
          "at": "2026-12-25T13:01:00+05:30"
        },
        {
          "status": "ACCEPTED",
          "at": "2026-12-25T13:01:30+05:30"
        }
      ]
    }
  ],
  "total": 1,
  "page": 1,
  "limit": 10,
  "has_more": false
}
```

### Order status

**This is an accelerated delivery simulation.** An order is `DELIVERED` seven minutes after it is placed, whatever its `eta_minutes`, which stays the estimate of the real delivery time.

| Seconds since placing | Status |
|---|---|
| 0 | `PLACED` |
| 30 | `ACCEPTED` |
| 120 | `PREPARING` |
| 240 | `OUT_FOR_DELIVERY` |
| 420 | `DELIVERED` |

Nothing runs in the background: the status is worked out when the order is read. `ORDER_STATUS_SECONDS` (default `30,120,240,420`) changes the times. It must be four increasing whole numbers above 0, or order requests fail with `internal_error`.

- History is newest first. Orders placed at the same instant are ordered by id.
- A user sees and cancels all of their own orders, from any client or conversation. Anyone else's is `not_found`.
- Cancelling works in `PLACED` and `ACCEPTED` only; an already cancelled order is `cancel_not_allowed`. The items do not return to the cart.
- A cancelled order's timeline holds the statuses it reached, then `CANCELLED`.
- Cancelling with the browser cookie needs the site's own origin. A bearer token does not.

### `GET /api/orders/{id}`

Track an order. `timeline` holds the statuses reached so far.

**Auth:** user. **Success:** 200. **Errors:** `unauthorized`, `not_found`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | In the path |

**Output**

Same shape as `POST /api/orders`.

### `GET /api/orders/{id}/events`

Server-sent events. Each event's data is an order, sent at once and then when the status changes.

**Auth:** session. **Success:** 200. **Errors:** `unauthorized`, `not_found`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | In the path |

**Output**

The stream, in order:

```text
retry: 1000

data: {"id":"...","status":"PLACED", ...}

: waiting

data: {"id":"...","status":"ACCEPTED", ...}
```

| Line | Meaning |
|---|---|
| `retry: 1000` | Sent first: reconnect one second after the stream ends |
| `data: <order>` | The whole order on one line, the shape of `GET /api/orders/{id}`. No `event` or `id` fields |
| `: waiting` | A comment sent while nothing changes, so proxies keep the connection open. Ignore it |

- The order is read again every 3 seconds, so a cancellation from any client appears.
- The stream ends after `DELIVERED` or `CANCELLED`. Close the `EventSource` then, or the browser reconnects.
- Otherwise it ends after about 50 seconds, or when the session ends. Reconnecting sends the current order again; no events are replayed.
- A browser should poll `GET /api/orders/{id}` while the stream is down, as `lib/order-watch.ts` does every 5 seconds.
- A proxy in front must not buffer `text/event-stream`. The answer carries `X-Accel-Buffering: no`; Caddy streams it as it arrives.

### `POST /api/orders/{id}/cancel`

Cancel an order that is still `PLACED` or `ACCEPTED`. No body.

**Auth:** user. **Success:** 200. **Errors:** `unauthorized`, `not_found`, `cancel_not_allowed`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | In the path |

**Output**

```json
{
  "id": "ord_01",
  "status": "CANCELLED",
  "restaurant": {
    "id": "R001",
    "name": "Chaat Hub 1"
  },
  "items": [
    {
      "dish_id": "D0001",
      "name": "Mysore Masala Dosa",
      "veg_type": "veg",
      "allergens": [],
      "unit_price": 343,
      "quantity": 1,
      "line_total": 343
    },
    {
      "dish_id": "D0005",
      "name": "Idli Sambar",
      "veg_type": "veg",
      "allergens": [],
      "unit_price": 286,
      "quantity": 2,
      "line_total": 572
    }
  ],
  "total": 915,
  "eta_minutes": 57,
  "placed_at": "2026-12-25T13:01:00+05:30",
  "timeline": [
    {
      "status": "PLACED",
      "at": "2026-12-25T13:01:00+05:30"
    },
    {
      "status": "ACCEPTED",
      "at": "2026-12-25T13:01:30+05:30"
    },
    {
      "status": "CANCELLED",
      "at": "2026-12-25T13:02:00+05:30"
    }
  ]
}
```

## Internal (used only by the Genie agent)

### `GET /api/internal/genie/context`

The user and conversation that the Genie token belongs to, so the agent can refuse any other conversation.

**Auth:** internal. **Success:** 200. **Errors:** `unauthorized`, `forbidden`.

**Output**

```json
{
  "user": {
    "id": "user_01"
  },
  "conversation_id": "conv_01",
  "allow_nonveg": false,
  "allowed_allergens": []
}
```

### `POST /api/internal/genie/allow-nonveg`

Record that the user allowed non-veg food in this chat. The agent calls it only after its code has read a clear yes to its question. For this conversation's token, the diet then counts as non-veg in search, menus, dishes, the cart, preview and placement. The saved profile and allergies do not change. A diet limit saved on the cart is cleared. No body.

**Auth:** internal. **Success:** 200. **Errors:** `unauthorized`, `forbidden`.

**Output**

```json
{
  "allow_nonveg": true
}
```

### `POST /api/internal/genie/allow-allergens`

Record that the user allowed these allergens in this chat, after the agent's code read a clear yes to a question naming them. Matching exclusions saved on the cart are cleared. `exclude_allergens` in the reply is what was stated in the chat and still applies. The saved profile does not change.

**Auth:** internal. **Success:** 200. **Errors:** `validation_error`, `unauthorized`, `forbidden`.

**Input**

```json
{
  "allergens": ["dairy"],
  "exclude_allergens": []
}
```

**Output**

```json
{
  "allowed_allergens": ["dairy"],
  "exclude_allergens": []
}
```

### `GET /api/internal/genie/blocked-dishes`

What this chat currently avoids and, with `dish_name`, up to 5 dishes of that name that it hides.

**Auth:** internal. **Success:** 200. **Errors:** `validation_error`, `unauthorized`, `forbidden`.

**Output**

```json
{
  "blocked": ["dairy"],
  "dishes": [
    { "name": "Paneer Tikka", "restaurant_name": "Green Cafe 77", "blocked_by": ["dairy"] }
  ]
}
```

### `POST /api/internal/genie/questions`

Open an approval question for the token's chat, replacing any open one. It is bound to the user, the chat and the cart it asks about. A consent question needs a total above ₹2,000 that matches the cart. A confirmation question needs a preview of this user and chat that is unused and unexpired.

**Auth:** internal. **Success:** 201. **Errors:** `validation_error`, `unauthorized`, `forbidden`, `cart_changed`, `total_changed`, `confirmation_invalid`, `confirmation_expired`, `confirmation_used`.

**Input**

```json
{
  "type": "confirmation",
  "confirmation_id": "conf_01"
}
```

**Output**

```json
{
  "question_id": "question_01",
  "expires_at": "2026-12-25T13:05:00+05:30"
}
```

### `POST /api/internal/genie/questions/close`

Close this chat's open question because the user said no or moved on. No body.

**Auth:** internal. **Success:** 200. **Errors:** `unauthorized`, `forbidden`.

**Output**

```json
{
  "closed": true
}
```

### `POST /api/internal/orders/consent`

Record that the user accepted a total above ₹2,000. Both values must match the current cart. Bound to the user, cart version, profile version and total. Valid for 10 minutes.

**Auth:** internal. **Success:** 201. **Errors:** `validation_error`, `unauthorized`, `forbidden`, `cart_changed`, `total_changed`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `total` | integer | yes |  |
| `cart_version` | integer | yes |  |

Example request body:

```json
{
  "total": 2058,
  "cart_version": 3
}
```

**Output**

```json
{
  "consent_id": "cons_01",
  "expires_at": "2026-12-25T13:10:00+05:30"
}
```

### `POST /api/internal/orders/approve`

Record that the user confirmed a preview, before the order is placed. The confirmation must belong to the same user and conversation as the Genie token.

**Auth:** internal. **Success:** 201. **Errors:** `validation_error`, `unauthorized`, `forbidden`, `confirmation_invalid`, `confirmation_expired`, `confirmation_used`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `confirmation_id` | string | yes |  |

Example request body:

```json
{
  "confirmation_id": "conf_01"
}
```

**Output**

```json
{
  "approval_id": "appr_01",
  "confirmation_id": "conf_01",
  "expires_at": "2026-12-25T13:05:00+05:30"
}
```

## Conversations and chat

### `POST /api/conversations`

Start a conversation owned by the signed-in user. No body. `id` is made by the server; `title` is null until set; `created_at` is a time.

**Auth:** session. **Success:** 201. **Errors:** `unauthorized`, `forbidden`.

**Output**

```json
{
  "id": "conv_01",
  "title": "Dosa for lunch",
  "created_at": "2026-12-25T12:55:00+05:30"
}
```

### `GET /api/conversations`

The signed-in user's own conversations, newest first.

**Auth:** session. **Success:** 200. **Errors:** `unauthorized`.

**Output**

```json
{
  "conversations": [
    {
      "id": "conv_01",
      "title": "Dosa for lunch",
      "created_at": "2026-12-25T12:55:00+05:30"
    }
  ]
}
```

### `GET /api/conversations/{id}`

The conversation's fields, plus `messages` (each `role` is `user` or `assistant`, with `content`) and `pending`: null, or the question waiting for an answer, shaped like the `consent_required` or `confirmation_required` event below. Another user's conversation is `not_found`. The confirmation id is never sent to the browser.

**Auth:** session. **Success:** 200. **Errors:** `unauthorized`, `not_found`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | In the path |

**Output**

```json
{
  "id": "conv_01",
  "title": "Dosa for lunch",
  "created_at": "2026-12-25T12:55:00+05:30",
  "messages": [
    {
      "role": "user",
      "content": "one Mysore masala dosa and two idli sambar, no peanuts"
    },
    {
      "role": "assistant",
      "content": "Here is your order. Shall I place it?"
    }
  ],
  "pending": {
    "type": "confirmation_required",
    "question_id": "q_confirm_01",
    "summary": {
      "expires_at": "2026-12-25T13:05:00+05:30",
      "cart_version": 2,
      "restaurant": {
        "id": "R001",
        "name": "Chaat Hub 1"
      },
      "items": [
        {
          "dish_id": "D0001",
          "name": "Mysore Masala Dosa",
          "veg_type": "veg",
          "allergens": [],
          "unit_price": 343,
          "quantity": 1,
          "line_total": 343
        },
        {
          "dish_id": "D0005",
          "name": "Idli Sambar",
          "veg_type": "veg",
          "allergens": [],
          "unit_price": 286,
          "quantity": 2,
          "line_total": 572
        }
      ],
      "total": 915,
      "eta_minutes": 57,
      "address": "12 MG Road, Bengaluru",
      "warnings": [
        "The total is above your usual budget of 500."
      ]
    }
  }
}
```

### `GET /api/group`

The caller's own open group order, if any. `group` is null when there is none.

**Auth:** session. **Success:** 200. **Errors:** `unauthorized`.

```json
{
  "group": {
    "id": "grp_01",
    "status": "open",
    "is_owner": true,
    "restaurant": {
      "id": "R001",
      "name": "Spice Garden"
    },
    "expires_at": "2026-12-28T21:00:00+05:30",
    "version": 2,
    "members": [
      {
        "id": "usr_01",
        "name": "Asha",
        "you": true,
        "owner": true,
        "items": [
          {
            "dish_id": "D0001",
            "name": "Masala Dosa",
            "allergens": [],
            "quantity": 1,
            "line_total": 180
          }
        ]
      },
      {
        "id": "usr_02",
        "name": "Ravi",
        "you": false,
        "owner": false,
        "items": [
          {
            "dish_id": "D0002",
            "name": "Paneer Tikka",
            "allergens": [
              "dairy"
            ],
            "quantity": 1,
            "line_total": 260
          }
        ]
      }
    ],
    "total": 440
  }
}
```

### `POST /api/group`

Move the cart into a new group order and get its invitation. Ends the caller's previous group. The personal cart is left empty. The token is shown only here and by the link endpoint.

**Auth:** session. **Success:** 201. **Errors:** `unauthorized`, `forbidden`, `cart_empty`, `diet_conflict`, `allergen_conflict`, `restaurant_closed`, `different_city`, `rate_limited`.

```json
{
  "group_id": "grp_01",
  "token": "invite-token-shown-once"
}
```

### `POST /api/group/join`

Join a group order with its invitation. At most six people, the owner included.

**Auth:** session. **Success:** 200. **Errors:** `unauthorized`, `validation_error`, `forbidden`, `not_found`, `rate_limited`.

```json
{
  "group_id": "grp_01"
}
```

### `GET /api/group/{id}`

The group order: who added what. Members only. Never shows anyone's diet, allergies or address.

**Auth:** session. **Success:** 200. **Errors:** `unauthorized`, `not_found`.

```json
{
  "id": "grp_01",
  "status": "open",
  "is_owner": true,
  "restaurant": {
    "id": "R001",
    "name": "Spice Garden"
  },
  "expires_at": "2026-12-28T21:00:00+05:30",
  "version": 2,
  "members": [
    {
      "id": "usr_01",
      "name": "Asha",
      "you": true,
      "owner": true,
      "items": [
        {
          "dish_id": "D0001",
          "name": "Masala Dosa",
          "allergens": [],
          "quantity": 1,
          "line_total": 180
        }
      ]
    },
    {
      "id": "usr_02",
      "name": "Ravi",
      "you": false,
      "owner": false,
      "items": [
        {
          "dish_id": "D0002",
          "name": "Paneer Tikka",
          "allergens": [
            "dairy"
          ],
          "quantity": 1,
          "line_total": 260
        }
      ]
    }
  ],
  "total": 440
}
```

### `DELETE /api/group/{id}`

End the group order. Owner only.

**Auth:** session. **Success:** 200. **Errors:** `unauthorized`, `forbidden`, `not_found`.

```json
{
  "id": "grp_01",
  "status": "open",
  "is_owner": true,
  "restaurant": {
    "id": "R001",
    "name": "Spice Garden"
  },
  "expires_at": "2026-12-28T21:00:00+05:30",
  "version": 2,
  "members": [
    {
      "id": "usr_01",
      "name": "Asha",
      "you": true,
      "owner": true,
      "items": [
        {
          "dish_id": "D0001",
          "name": "Masala Dosa",
          "allergens": [],
          "quantity": 1,
          "line_total": 180
        }
      ]
    },
    {
      "id": "usr_02",
      "name": "Ravi",
      "you": false,
      "owner": false,
      "items": [
        {
          "dish_id": "D0002",
          "name": "Paneer Tikka",
          "allergens": [
            "dairy"
          ],
          "quantity": 1,
          "line_total": 260
        }
      ]
    }
  ],
  "total": 440
}
```

### `POST /api/group/{id}/link`

Replace the invitation. Owner only. The old link stops working; people who joined stay.

**Auth:** session. **Success:** 200. **Errors:** `unauthorized`, `forbidden`, `not_found`.

```json
{
  "group_id": "grp_01",
  "token": "invite-token-shown-once"
}
```

### `GET /api/group/{id}/menu`

The restaurant's dishes the caller may eat. Checked against the caller's own profile.

**Auth:** session. **Success:** 200. **Errors:** `unauthorized`, `forbidden`, `not_found`.

```json
{
  "dishes": [
    {
      "id": "D0001",
      "name": "Masala Dosa",
      "veg_type": "veg",
      "allergens": [],
      "price": 180
    }
  ],
  "hidden_unsafe_dishes": 2
}
```

### `POST /api/group/{id}/items`

Set the quantity of one dish. Members change their own dishes. The owner may also remove another member's with `member_id` and quantity 0.

**Auth:** session. **Success:** 200. **Errors:** `unauthorized`, `validation_error`, `forbidden`, `not_found`, `diet_conflict`, `allergen_conflict`, `restaurant_closed`, `different_city`, `different_restaurant`, `budget_exceeded`.

```json
{
  "id": "grp_01",
  "status": "open",
  "is_owner": true,
  "restaurant": {
    "id": "R001",
    "name": "Spice Garden"
  },
  "expires_at": "2026-12-28T21:00:00+05:30",
  "version": 2,
  "members": [
    {
      "id": "usr_01",
      "name": "Asha",
      "you": true,
      "owner": true,
      "items": [
        {
          "dish_id": "D0001",
          "name": "Masala Dosa",
          "allergens": [],
          "quantity": 1,
          "line_total": 180
        }
      ]
    },
    {
      "id": "usr_02",
      "name": "Ravi",
      "you": false,
      "owner": false,
      "items": [
        {
          "dish_id": "D0002",
          "name": "Paneer Tikka",
          "allergens": [
            "dairy"
          ],
          "quantity": 1,
          "line_total": 260
        }
      ]
    }
  ],
  "total": 440
}
```

### `POST /api/group/{id}/preview`

Check the whole group order and get a confirmation. Owner only. `version` is the group version the owner is looking at; if the dishes have changed since, the answer is `cart_changed`. Above 2000 rupees the answer is `consent_required` until `acknowledged_total` repeats the total.

**Auth:** session. **Success:** 200. **Errors:** `unauthorized`, `validation_error`, `forbidden`, `not_found`, `cart_empty`, `cart_changed`, `total_changed`, `diet_conflict`, `allergen_conflict`, `restaurant_closed`, `different_city`, `budget_exceeded`.

```json
{
  "status": "ready",
  "confirmation_id": "conf_01",
  "expires_at": "2026-12-28T19:05:00+05:30",
  "total": 440,
  "eta_minutes": 32,
  "address": null,
  "warnings": []
}
```

### `POST /api/group/{id}/place`

Place the previewed group order. Owner only. Any change to the dishes or to a member's profile refuses it. The personal order endpoints never accept this confirmation.

**Auth:** session. **Success:** 201. **Errors:** `unauthorized`, `validation_error`, `forbidden`, `not_found`, `confirmation_invalid`, `confirmation_expired`, `confirmation_used`, `cart_changed`, `cart_empty`, `diet_conflict`, `allergen_conflict`, `restaurant_closed`, `different_city`, `budget_exceeded`.

### `GET /api/suggestions`

Up to four dishes that suit the time of day (India time) and the weather in the profile city. Each is at an open restaurant, within the profile budget and passes the diet, the allergies and any restriction on the cart. `weather` is null when it cannot be had. Weather data by [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0).

**Auth:** session. **Success:** 200. **Errors:** `unauthorized`, `rate_limited`.

```json
{
  "city": "Pune",
  "meal": "evening",
  "weather": "rainy",
  "dishes": [
    {
      "dish_id": "D0001",
      "name": "Vada Pav",
      "restaurant_id": "R001",
      "restaurant_name": "Spice Garden",
      "price": 60,
      "eta_minutes": 25
    }
  ]
}
```

### `POST /api/voice`

Turn speech into text. The body is the recording, as `Content-Type: audio/wav`, at most 30 seconds (1,000,000 bytes). Hindi is written in English letters. The text is only returned: nothing is sent to Genie. Limits: 10 a minute and 100 a day per user.

**Auth:** session. **Success:** 200. **Errors:** `validation_error`, `unauthorized`, `forbidden`, `rate_limited`.

```json
{ "text": "ek masala dosa add kar do" }
```

### `POST /api/chat`

The reply text arrives in `token` events, piece by piece; join them in order. A typed answer to a question is refused, as `question_invalid` in the stream, if it arrived before the question opened or names another one. `rate_limited` also means the last message is still being answered.

Send either a message or a button press. A press sends the `question_id` of the question on screen (see Approval questions below). The reply is a stream of server-sent events, and errors found before the stream starts use the normal error shape.

**Auth:** session. **Success:** 200. **Errors:** `validation_error`, `unauthorized`, `forbidden`, `not_found`, `question_invalid`, `question_expired`, `question_closed`, `cart_changed`, `total_changed`, `rate_limited`.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `conversation_id` | string | yes |  |
| `message` | string | one of | 1 to 2000 characters |
| `action` | string | one of | `consent`, `confirm` or `reject` |
| `question_id` | string | with `action` | From the question shown. Optional with `message` |

Example request body:

```json
{
  "conversation_id": "conv_01",
  "message": "one masala dosa, no peanuts"
}
```

**Output**

| Event `type` | Fields | Sent when |
|---|---|---|
| `token` | `text`: string | A piece of the reply; join them in order |
| `tool_call` | `id`: string, `name`: string, `arguments`: object | A tool starts |
| `tool_result` | `id`: string (same as the call), `name`: string, `ok`: boolean, `summary`: string | It ends |
| `cart` | `cart`: as `GET /api/cart` | The cart changed |
| `consent_required` | `question_id`: string, `expires_at`: time, `total`: integer, `cart_version`: integer | Above ₹2,000; show a Consent button |
| `confirmation_required` | `question_id`: string, `summary`: a ready preview without `status` and `confirmation_id` (it has `expires_at`) | Show Confirm and Reject |
| `order_placed` | `order`: as `POST /api/orders` | The order was created |
| `error` | `error`: `code`, `message` | Something failed |
| `done` | none | Always last, also after `error` |

Events never contain the confirmation id, including in `arguments`.

Each event is one `data:` line. The example lists one of every kind, not one real reply:

```json
[
  {
    "type": "tool_call",
    "id": "call_1",
    "name": "search_restaurants",
    "arguments": {
      "query": "dosa",
      "exclude_allergens": [
        "peanut"
      ]
    }
  },
  {
    "type": "tool_result",
    "id": "call_1",
    "name": "search_restaurants",
    "ok": true,
    "summary": "1 restaurant found"
  },
  {
    "type": "cart",
    "cart": {
      "version": 2,
      "restaurant": {
        "id": "R001",
        "name": "Chaat Hub 1"
      },
      "items": [
        {
          "dish_id": "D0001",
          "name": "Mysore Masala Dosa",
          "veg_type": "veg",
          "allergens": [],
          "unit_price": 343,
          "quantity": 1,
          "line_total": 343
        },
        {
          "dish_id": "D0005",
          "name": "Idli Sambar",
          "veg_type": "veg",
          "allergens": [],
          "unit_price": 286,
          "quantity": 2,
          "line_total": 572
        }
      ],
      "total": 915,
      "eta_minutes": 57,
      "max_total": 1000,
      "max_eta_minutes": null,
      "diet": null,
      "excluded_allergens": [
        "peanut"
      ]
    }
  },
  {
    "type": "token",
    "text": "Here is your order. Shall I place it?"
  },
  {
    "type": "consent_required",
    "question_id": "q_consent_01",
    "expires_at": "2026-12-25T13:10:00+05:30",
    "total": 2058,
    "cart_version": 3
  },
  {
    "type": "confirmation_required",
    "question_id": "q_confirm_01",
    "summary": {
      "expires_at": "2026-12-25T13:05:00+05:30",
      "cart_version": 2,
      "restaurant": {
        "id": "R001",
        "name": "Chaat Hub 1"
      },
      "items": [
        {
          "dish_id": "D0001",
          "name": "Mysore Masala Dosa",
          "veg_type": "veg",
          "allergens": [],
          "unit_price": 343,
          "quantity": 1,
          "line_total": 343
        },
        {
          "dish_id": "D0005",
          "name": "Idli Sambar",
          "veg_type": "veg",
          "allergens": [],
          "unit_price": 286,
          "quantity": 2,
          "line_total": 572
        }
      ],
      "total": 915,
      "eta_minutes": 57,
      "address": "12 MG Road, Bengaluru",
      "warnings": [
        "The total is above your usual budget of 500."
      ]
    }
  },
  {
    "type": "order_placed",
    "order": {
      "id": "ord_01",
      "status": "ACCEPTED",
      "restaurant": {
        "id": "R001",
        "name": "Chaat Hub 1"
      },
      "items": [
        {
          "dish_id": "D0001",
          "name": "Mysore Masala Dosa",
          "veg_type": "veg",
          "allergens": [],
          "unit_price": 343,
          "quantity": 1,
          "line_total": 343
        },
        {
          "dish_id": "D0005",
          "name": "Idli Sambar",
          "veg_type": "veg",
          "allergens": [],
          "unit_price": 286,
          "quantity": 2,
          "line_total": 572
        }
      ],
      "total": 915,
      "eta_minutes": 57,
      "placed_at": "2026-12-25T13:01:00+05:30",
      "timeline": [
        {
          "status": "PLACED",
          "at": "2026-12-25T13:01:00+05:30"
        },
        {
          "status": "ACCEPTED",
          "at": "2026-12-25T13:01:30+05:30"
        }
      ]
    }
  },
  {
    "type": "error",
    "error": {
      "code": "cart_changed",
      "message": "The cart changed. Please review it again."
    }
  },
  {
    "type": "done"
  }
]
```

## Approval questions

Each time Genie asks for consent or confirmation it makes a new question with its
own `question_id`. The id only says which question a button press answers. It is
not the confirmation id, and it replaces none of the cart version, total,
confirmation, expiry, diet or allergen checks. External MCP clients do not use
it: `place_order` still takes only `confirmation_id`.

**Required of the implementation (issues 9, 13 and 14).** The contracts do not
enforce these.

1. Generate a random, unused `question_id` for every question, including a
   repeated one.
2. Keep the question on the server, bound to the user, the conversation, its type
   (consent or confirmation), the cart version, profile version, total, expiry
   and, for confirmation, the confirmation id of the preview.
3. A conversation has at most one open question. A new question, a cart or
   profile change, or an unrelated message closes the previous one.
4. A consent question expires after 10 minutes. A confirmation question expires
   with its preview.
5. Answering is one conditional database update from open to answered. Only the
   request that makes that change continues, so two clicks cannot both act.
6. An exact typed "yes" answers the open question through the same steps.
7. Then run every existing check again. A confirmation can be used once, and one
   confirmation creates at most one order.

| The press is refused when | Code |
|---|---|
| The id is unknown, belongs to another user or conversation, or the action does not fit its type (`consent` for consent, `confirm` for confirmation; `reject` for either) | `question_invalid` |
| The question has expired | `question_expired` |
| It was already answered, or closed by a newer question or a change | `question_closed` |
| The cart or total no longer matches | `cart_changed`, `total_changed` |

Another user's conversation is `not_found`. A refused press approves nothing and
places no order.

## MCP tools

Clients connect to `/mcp` with `Authorization: Bearer <token>`. Each tool calls
one REST endpoint with the user's token, so inputs, outputs, limits and errors
are those of that endpoint. Tool errors are `{code, message}`, plus `order_id`
with `confirmation_used`, so a client that lost the first reply can track the order. Unknown
arguments are refused.
`place_order` and `cancel_order` are marked destructive.

| Tool | Endpoint | Input (`?` optional) | Output |
|---|---|---|---|
| `search_restaurants` | `GET /api/restaurants` | `city?, cuisine?, query?, diet?, exclude_allergens?, max_price?, max_total?, min_rating?, max_eta_minutes?, min_spice_level?, open_only?, page?, limit?, sort_by?, sort_order?` | search result |
| `get_menu` | `GET /api/restaurants/{id}/menu` | `restaurant_id, diet?, exclude_allergens?, max_price?` | menu |
| `add_to_cart` | `POST /api/cart/items` | `dish_id, quantity?, mode?, diet?, exclude_allergens?, max_total?, max_eta_minutes?, reset?` | cart |
| `view_cart` | `GET /api/cart` | none | cart |
| `preview_order` | `POST /api/orders/preview` | `max_total?, exclude_allergens?, acknowledged_total?, cart_version?` | preview |
| `place_order` | `POST /api/orders` | `confirmation_id` | order |
| `track_order` | `GET /api/orders/{id}` | `order_id` | order |
| `cancel_order` | `POST /api/orders/{id}/cancel` | `order_id` | order |

- A successful result carries the REST response as `structuredContent`, matching the tool's output schema.
- A failed one has `isError` and the `{code, message}` JSON as text, with no `structuredContent`: MCP clients check that against the output schema even for errors.
- Nothing is retried. Each call has one 30 second deadline. If `place_order` or `cancel_order` gets no answer in time, a server error or a reply that does not match the contract, the error says the outcome is unknown.

[`contracts/cases.json`](../contracts/cases.json) lists valid and invalid inputs
that both the zod and Pydantic schemas are tested against.

Example arguments for `add_to_cart`:

```json
{
  "dish_id": "D0001",
  "quantity": 1
}
```
