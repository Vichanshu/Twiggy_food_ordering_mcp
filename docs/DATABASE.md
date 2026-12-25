# Database design (issue 3)

**Status: approved. Applied and seeded on the Neon development branch on
2026-12-25.**

## ER diagram

```mermaid
erDiagram
  users ||--|| profiles : has
  users ||--o{ auth_tokens : owns
  users ||--o| carts : has
  users ||--o{ conversations : starts
  users ||--o{ orders : places
  users ||--o{ order_confirmations : previews
  users ||--o{ high_value_consents : gives
  restaurants ||--|{ dishes : serves
  restaurants |o--o{ carts : "selected in"
  restaurants ||--o{ orders : receives
  carts ||--o{ cart_items : contains
  dishes ||--o{ cart_items : "added as"
  orders ||--|{ order_items : contains
  dishes ||--o{ order_items : "copied to"
  order_confirmations ||--o| orders : "creates at most one"
  order_confirmations ||--o| genie_approvals : "approved by"
  order_confirmations |o--o{ approval_questions : "asked about"
  conversations ||--o{ approval_questions : asks
  conversations |o--o{ high_value_consents : "Genie only"
  conversations |o--o{ order_confirmations : "Genie only"
  conversations ||--o{ genie_approvals : records
  conversations |o--o{ auth_tokens : "Genie token"

  users {
    text id PK
    text email UK "null for evaluator users"
    text password_hash "null for evaluator users"
    text name "null for evaluator users"
    timestamptz created_at
  }
  profiles {
    text user_id PK, FK
    text address "null allowed"
    float lat "null allowed"
    float lng "null allowed"
    text city
    diet diet
    allergen_list allergens
    int budget "default 500, not a hard limit"
    int version "from 1, only goes up"
  }
  auth_tokens {
    text id PK
    text user_id FK
    text token_hash UK
    token_channel channel "session, mcp, genie"
    text conversation_id FK "genie only"
    timestamptz expires_at "null for mcp until revoked"
    timestamptz revoked_at
    timestamptz created_at
  }
  restaurants {
    text id PK "R001 to R120"
    text name
    text city
    text cuisine
    text description "never returned"
    float lat
    float lng
    float rating
    text open_hours
    boolean is_open
    int price_band
  }
  dishes {
    text id PK "D0001 to D3000"
    text restaurant_id FK
    text name
    veg_type veg_type
    boolean jain_friendly
    int spice_level
    allergen_list allergens
    int price
    int prep_minutes
    float rating
  }
  carts {
    text id PK
    text user_id FK, UK
    text restaurant_id FK "null when empty"
    int version "from 0, never reset"
    int max_total "explicit order limit"
    diet diet "stricter diet for this order"
    allergen_list excluded_allergens
    int max_eta_minutes "optional delivery limit"
  }
  cart_items {
    text cart_id PK, FK
    text dish_id PK, FK
    text restaurant_id FK "must match cart and dish"
    int quantity
  }
  conversations {
    text id PK
    text user_id FK
    text title
    timestamptz created_at
  }
  order_confirmations {
    text id PK "confirmation_id"
    text user_id FK
    order_channel channel "mcp, genie"
    text conversation_id FK "genie only"
    int cart_version
    int profile_version
    int total
    json snapshot
    timestamptz expires_at
    timestamptz used_at
    timestamptz created_at
  }
  high_value_consents {
    text id PK
    text user_id FK
    order_channel channel "mcp, genie"
    text conversation_id FK "genie only"
    int cart_version
    int profile_version
    int total
    timestamptz expires_at
    timestamptz used_at
    timestamptz created_at
  }
  approval_questions {
    text id PK "question_id"
    text user_id FK
    text conversation_id FK
    question_type type "consent, confirmation"
    question_status status "open, accepted, rejected, closed"
    int cart_version
    int profile_version
    int total
    text confirmation_id FK "confirmation only"
    timestamptz expires_at
    timestamptz answered_at
    timestamptz created_at
  }
  genie_approvals {
    text id PK
    text confirmation_id FK, UK
    text user_id FK
    text conversation_id FK
    timestamptz expires_at
    timestamptz used_at
    timestamptz created_at
  }
  orders {
    text id PK
    text user_id FK
    text restaurant_id FK
    text confirmation_id FK, UK
    int total
    int eta_minutes
    text delivery_address "null allowed"
    text delivery_city
    float delivery_lat
    float delivery_lng
    location_source location_source "saved, city_centre"
    timestamptz placed_at
    timestamptz cancelled_at
  }
  order_items {
    text order_id PK, FK
    text dish_id PK, FK
    text restaurant_id FK "must match order and dish"
    text name "snapshot"
    veg_type veg_type "snapshot"
    allergen_list allergens "snapshot"
    int unit_price "snapshot"
    int quantity
  }
```

## External and Genie flows
External MCP clients need no conversation, `question_id`, service key or browser
session. Their confirmations and consents have `channel = mcp` and no
conversation. A consent row is written when `preview_order` receives a matching
`acknowledged_total` for a total **strictly above** 2,000 rupees.
`approval_questions` and `genie_approvals` are used by Genie only.

## Ownership enforced by the database
| Rule | How |
|---|---|
| A Genie record's conversation belongs to its user | Foreign key `(conversation_id, user_id)` to `conversations` |
| An order uses its own user's confirmation, once | Foreign key `(confirmation_id, user_id)`; unique `confirmation_id` |
| An approval or confirmation question matches the confirmation's user and conversation | Foreign key `(confirmation_id, user_id, conversation_id)` |
| A cart or order holds dishes of one restaurant | Foreign keys on `(cart or order id, restaurant_id)` and `(dish_id, restaurant_id)` |
| One cart per user | Unique `carts.user_id` |
| One open question per conversation | Partial unique index where `status = 'open'` |

The backend must still enforce, in transactions: versions match the current cart
and profile, nothing is expired, a question and confirmation are claimed once
(conditional update), consent exists above the threshold, diet, allergens, open
restaurant, order limit, and that a change bumps the version.

After an order the cart is kept: items are removed, restrictions cleared and
`version` increased, so an old confirmation can never match again.

## Columns and constraints
| Constraint | Source of the range |
|---|---|
| `spice_level` 0 to 5 | Data has 0 to 5 (the README says 1 to 5) |
| `price_band` 1 to 4 | README; data uses 1 to 3 |
| `rating` 0 to 5 | Data 3.0 to 4.9; API rating filter is 0 to 5 |
| `price`, `prep_minutes`, totals, ETA at least 0 | API contracts; data is positive |
| `quantity` above 0 | API contracts; the upper limit is configuration, not the database |
| `budget`, `max_total` above 0 | API contracts |
| `diet`: veg, jain, eggetarian, nonveg | Brief and contracts |
| `veg_type`: veg, egg, nonveg | Dataset |
| Allergens: dairy, gluten, soy, peanut, tree_nut, egg, shellfish | Dataset |
| Money in whole rupees | All dataset prices are integers; contracts require integers |
| `email` and `password_hash` both set or both null | Evaluator users have neither |
| Session and Genie tokens need `expires_at`; Genie needs a conversation | Token rules below |
| Genie confirmations and consents need a conversation; MCP ones have none | Channel rules |

No column exists for a field the dataset or contracts do not have. City and
cuisine are plain text, so no list is invented.

## Referential actions
- Catalogue rows: `RESTRICT`. Restaurants and dishes in use cannot be deleted.
- Orders, order items and used confirmations: `RESTRICT`, so history is kept.
- Deleting a user without orders cascades to profile, tokens, cart and
  conversations. No endpoint deletes users or conversations.
- Cart items cascade with their cart. Updates to ids are `RESTRICT`.

## Token lifetimes (approved)
| Token | Lifetime |
|---|---|
| Session | 7 days |
| Genie | 15 minutes, renewed in issue 13 or 14 |
| MCP and evaluator | No expiry; until revoked |

Only hashes are stored.

## Implementation
| What | File |
|---|---|
| Models and enums | `apps/web/prisma/schema.prisma` |
| Migration, with hand-written checks and the partial index | `apps/web/prisma/migrations/` |
| Seed and verification | `apps/web/prisma/seed-data.ts`, `seed.ts` (`npm run db:seed`) |
| Database tests | `apps/web/prisma/database.test.ts` |

The seed reuses the API's dish and restaurant schemas to validate the files. It
runs with plain Node, so no new dependency was needed.

## Budgets
The profile's `budget` is a preference: going over it only warns. An order limit
is `max_total`, which `add_to_cart` and `preview_order` accept from any client.
Issues 8 and 9 store it on the cart and in the confirmation snapshot and enforce
it again at placement.

## Tests
- Ownership foreign keys, one cart per user, unique token hash and confirmation.
- Invalid values, channel rules, a second open question, evaluator user nulls.
- Seeding twice; a price change leaves order items unchanged.
- Migration from empty gives no drift, keeps the custom SQL, and leaves a
  `langgraph` schema untouched.

## Safety
- Tests read only `TEST_DATABASE_URL`, refuse any host that is not this machine,
  and work in a new database that they drop afterwards.
- Neon gets `prisma migrate deploy` only, never `migrate dev` or `reset`, which
  can drop data.
- The target branch is checked before the first migration.
