# Start here

Before doing any work, read these in order:

1. `docs/CONTEXT.md` - the project, its rules and where things stand
2. `docs/DECISIONS.md` - what was decided and why
3. `docs/PLAN.md` - architecture and tool contracts
4. The GitHub issue you are working on (`gh issue view <number>`)

## Keep the context current

After a meaningful change, update `docs/CONTEXT.md`. When a design decision is
made or reversed, add it to `docs/DECISIONS.md`. A new session should be able to
continue from these files alone.

## Coding principles

These apply to every implementation task. Write code another developer can read,
explain, debug and change. Prefer the simplest correct solution, not the
shortest or the cleverest. Teach through the code: fundamentals first,
straightforward logic and meaningful names, in the style of CampusX and
Chai aur Code.

### Keep it simple (KISS, YAGNI)

- Build only what the current issue needs.
- No unnecessary abstractions, wrappers, classes, interfaces, factories, design
  patterns or architectural layers.
- No helper for a trivial one-off operation unless it clearly reads better.
- No new dependency when the existing stack or standard library is enough.
- No premature optimisation or generalisation.
- No unused imports, variables, functions, files or dead code.

### Readability

- Descriptive names, explicit logic and straightforward control flow.
- Early returns rather than deep nesting. No clever one-liners.
- One responsibility per function. Organise files without splitting them into
  many tiny ones.
- Comments say why, not what. Avoid boilerplate and long in-source docs.

### Next.js and TypeScript

- Standard App Router conventions and straightforward route handlers.
- Separate business logic only for real reuse, testing or separation of concerns.
- Use Prisma directly; no repository layer without a reason.
- Proper types without complex generics. No unnecessary hooks or React
  abstractions.

### Python, FastAPI and MCP

- Idiomatic Python; functions over classes unless a class clearly helps.
- Pydantic for validation where appropriate.
- No unnecessary decorators, inheritance or custom frameworks.
- MCP tools stay thin.

### LangGraph

- Explicit state, nodes, edges and conditional routing, using the standard APIs.
- The graph must be easy to draw and explain.
- Tool execution, memory and confirmation flows must be easy to trace.
- Safety decisions are made in code, not left to prompts.

### Never simplify away

Authentication, authorisation, input validation, database transactions, error
handling, type safety, guardrails and tests. Keep them, implemented as simply
and reliably as possible. Keep all agreed decisions, hackathon requirements and
security guarantees.

### Workflow for each issue

1. Understand the requirements and acceptance criteria.
2. Inspect the existing code.
3. Find the simplest implementation that satisfies them.
4. Reuse existing code where appropriate.
5. Implement only the current issue.
6. Review the result for unnecessary complexity.
7. Run the relevant tests and checks.

Then explain: what was implemented; which files changed and why; how it works;
important design decisions; and how to test it.

If something complex is really necessary, say why the simpler option is not
enough.
