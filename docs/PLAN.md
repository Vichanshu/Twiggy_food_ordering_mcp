# Twiggy Genie plan

Tasks and acceptance criteria live in the GitHub issues. This document holds
the decisions they share.

## Architecture

```text
Browser ─► Next.js: UI, sessions, REST, /api/chat proxy, /mcp rewrite
              │                      │                 ▲
              ▼                      ▼                 │ REST, user's token
        apps/ai (one Python service)                   │
          LangGraph agent ──MCP──► MCP server ─────────┘
              │                      ▲
              │                      └── external MCP clients and hidden tests (via /mcp)
              └──► /api/internal/orders/{consent,approve}

Next.js ─► TypeScript services ─► Prisma ─► Neon PostgreSQL
LangGraph saver and store ─► Neon, `langgraph` schema
```

- Commerce rules exist only in TypeScript services.
- MCP tools call REST. The agent reaches commerce through MCP, apart from the
  two internal approval endpoints.
- Neon for development and production. Prisma owns application migrations;
  LangGraph owns its own tables.
- One SDK version, `mcp>=1.28,<2`, because `langchain-mcp-adapters` requires
  it. Verified from package metadata; runtime compatibility is tested in issue 2.
- Lockfiles are committed. The repository is public.

## MCP tools

| Tool | Input (`?` optional) | Output |
|---|---|---|
| `search_restaurants` | `city?, cuisine?, query?, diet?, exclude_allergens?, max_price?, max_total?, min_rating?, max_eta_minutes?, min_spice_level?, open_only?, page?, limit?, sort_by?, sort_order?` | restaurants with ETA and matching dishes, `total`, `has_more` |
| `get_menu` | `restaurant_id, diet?, exclude_allergens?, max_price?` | safe dishes, hidden count |
| `add_to_cart` | `dish_id, quantity?, mode?(add/set), diet?, exclude_allergens?, max_total?, max_eta_minutes?, reset?` | cart and version. `quantity` may be left out only with `add` (adds 1); `set` needs it |
| `view_cart` | none | cart |
| `preview_order` | `max_total?, exclude_allergens?, acknowledged_total?, cart_version?` | `ready` with confirmation id, or `consent_required` |
| `place_order` | `confirmation_id` | order id, status, total, ETA |
| `track_order` | `order_id` | status, timeline |
| `cancel_order` | `order_id` | cancelled |

Identity comes from the bearer token. Errors are `{code, message}`.

## Rules

Diet, allergen, availability, opening-hour, budget and ETA rules are described in
`ARCHITECTURE.md` and implemented in `apps/web/lib/rules/`. Dataset values are never invented: there are no fees, dish
availability or addresses in the data.

## Orders

1. Preview.
2. Above ₹2,000: consent bound to cart version, profile version and total, then
   a new preview.
3. Explicit confirmation, bound to the preview.
4. Placement through `place_order`.

- Genie: the model never has `place_order`. A trusted node records approval
  with the backend, then calls `place_order` over MCP. The backend rejects a
  Genie confirmation without that approval.
- External clients: the same tools and two-step consent. The server cannot
  prove a human agreed inside another application.
- Any cart or profile change voids confirmation, consent and approval.

## Agent

Graph, state, limits and recovery are defined in issues 13 and 14.
`AsyncPostgresSaver` holds conversation state and `AsyncPostgresStore` holds
preferences, both isolated per user. Credentials are never persisted. Profile
restrictions override memory.

## Testing

Commerce and MCP regression tests grow with the backend (issue 24). The final
evaluation (issue 18) reports supplied intents, adversarial cases and protocol
cases separately.

## Dataset notes

- No biryani in open restaurants in Bengaluru, Delhi or Pune (intents 5, 15, 29).
- No tree-nut-free dessert under 150 in Mumbai or Hyderabad (intents 20, 34).
- "Spice House 7" (intent 6) does not exist.
- `spice_level` is 0 to 5.
- Dish names repeat within restaurants; use ids.
- Some descriptions contain injections; they are never sent to a model.

## Open questions

- How organisers score the intents that conflict with the data.
