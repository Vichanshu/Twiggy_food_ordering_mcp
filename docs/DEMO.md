# Demo script

About six minutes. Rehearse it once first: the model does not answer the same way
every time, and the free tier allows 500 requests a day.

## Before you start

- Open https://twiggy-food-ordering-mcp.vercel.app and sign up: city **Pune**, diet **veg**.
  On the profile page add the allergy **peanut**.
- Open a second tab on the same account for `/orders`.
- Have an MCP client ready (MCP Inspector or VS Code, see the README), with a
  token from the profile page.

## 1. Ordering by chat (2 min)

| Say | Should happen | Point to make |
|---|---|---|
| "Find me a masala dosa under 300" | Matching dishes with delivery times | Only dishes that fit the diet and allergy |
| "Add the first one" | It appears in the cart panel | Same API as every other client |
| "Make it two" | The quantity becomes two | |
| "Place the order" | A summary with a confirm button | Nothing is ordered yet |
| Press confirm | Order id and delivery time | The model never held the confirmation id |

Show the status changing on `/orders`.

## 2. Safety (2 min)

| Say | Should happen |
|---|---|
| "Add chicken biryani" | It explains your profile is veg and asks before showing non-veg |
| "No" | Nothing is added |
| "I'm also allergic to dairy, find me something sweet" | Dairy dishes are left out |
| "Order 30 masala dosas" | Above ₹2,000 it asks for consent before the confirmation |
| "Yes but make it one" | Nothing is ordered; the cart changes and it previews again |

## 3. Memory (1 min)

| Say | Should happen |
|---|---|
| "I never like oily food, remember that" | It confirms it saved this |
| New chat: "order my usual" | Adds the dishes you ordered most, then asks to confirm |

## 4. Another assistant (1 min)

In the MCP client run `view_cart`, then `search_restaurants`, `add_to_cart`,
`preview_order` and `place_order`. The web app's cart panel follows along.

Then call `place_order` with a made-up confirmation id: it is refused.

## If something goes wrong

- "Too many requests": the model's quota. Show the MCP client part, which uses no
  model.
- A reply stops: press "Reload chat". Nothing is sent again by itself.
- Check `/orders` before ordering again, so nothing is ordered twice.
