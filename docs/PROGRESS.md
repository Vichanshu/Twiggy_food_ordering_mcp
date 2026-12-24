# Progress

## Issue 1: monorepo and local environment (done, 2026-12-24)

Done:
- Folders, `.gitignore`, Next.js app, Python service, health endpoints
- Lockfiles: `package-lock.json`, hashed `requirements*.lock`
- Prisma initialised (no models yet)
- Lint, type check, tests and a CI workflow
- README, ARCHITECTURE, PLAN, PROGRESS

Verified:
- Both apps connect to Neon: `/api/health` and `/health` report `database: ok`
- A clean copy installs from the lockfiles and passes all checks

Follow-up for issue 19: the health endpoints open a database connection per
call, so rate limit them or restrict them at ingress before public deployment.

