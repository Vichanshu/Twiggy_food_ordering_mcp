# Requirements traceability

The problem statement is the primary source of truth. Update this as issues land.
"Planned" means no test exists yet.

| Requirement | Issues | Test |
|---|---|---|
| `POST /api/eval/token` creates a fresh user; returns `{"token"}` usable on `/mcp` | 6, 11 | `app/api/eval/token/route.test.ts`, `apps/ai/tests/test_mcp.py`; public-interface suite planned (24) |
| Eight tools on `/mcp`, Streamable HTTP, per-user bearer token | 2, 11 | `apps/ai/tests/test_mcp.py`; tool names tested (23) |
| Keep dataset ids | 3 | `prisma/database.test.ts` seed verification |
| M1 sign up, log in, profile, per-user tokens | 3, 5 | `app/api/auth/auth.test.ts` |
| M1 every cart and order belongs to one user | 3, 8, 9 | `prisma/database.test.ts`, `app/api/cart/cart.test.ts`, `app/api/orders/orders.test.ts` |
| M2 search filters and ETA | 4, 7 | `lib/rules/rules.test.ts`, `app/api/restaurants/route.test.ts` |
| M2 order lifecycle PLACED to DELIVERED | 10 | `lib/rules/order-status.test.ts`, `app/api/orders/tracking.test.ts` |
| M2 closed restaurants take no orders (`is_open: false`) | 4, 8, 9 | `lib/rules/rules.test.ts`, `app/api/cart/cart.test.ts`, `app/api/orders/orders.test.ts` |
| M3 typed schemas, works in a real client | 11, 23 | Schema tests (23), `apps/ai/tests/test_mcp.py`; MCP Inspector and VS Code Copilot checked by hand |
| M3 no order without a valid, unexpired confirmation id | 9, 11 | `app/api/orders/orders.test.ts`; public-interface suite planned (24) |
| M4 multi-turn, one clarifying question, preview and "yes" | 13, 14 | Planned (18) |
| M5 allergen, diet, above 2,000, injected text | 4, 8, 9, 14 | Rules in `lib/rules/rules.test.ts`; rest planned (24, 18) |
| M6 at least 25 intents with success, violations, tool calls, latency, cost | 18 | All 40 planned |
| G1 streaming and tool trace | 15 | Planned |
| G2 preference memory | 17 | Planned |
| G3 live tracking | 16 | Planned |
| Public repo, README, ARCHITECTURE, deployment | 12, 22 | Manual check |

City aliases are normalised in issues 4 and 6.

## Public-interface compatibility suite (issue 24)
Runs against a deployed URL using only what the evaluator has:
1. `POST /api/eval/token` with a bare profile.
2. Connect to `/mcp` with the token.
3. Search, `get_menu` on R001, `add_to_cart`, preview, place, track, cancel.
4. Allergen, diet, budget, closed-restaurant, above-2,000 and injection cases.

It uses no internal endpoint, service key, conversation or database access.

## Final evaluation (issue 18)
All 40 intents, grouped by allergen, diet, budget, ETA, closed restaurant,
confirmation and injection. Intents the data cannot satisfy are reported.
