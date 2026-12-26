#!/bin/sh
# Every deterministic test, with no language model. Needs a throwaway Postgres in
# TEST_DATABASE_URL, which the tests create and drop their own databases on.
set -eu
: "${TEST_DATABASE_URL:?set TEST_DATABASE_URL to a throwaway Postgres server}"
cd "$(dirname "$0")/.."

(cd apps/web && npm test)
(cd apps/ai && .venv/bin/pytest -q)
