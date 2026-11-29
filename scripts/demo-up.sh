#!/usr/bin/env bash
# One-command demo environment (T-60): builds and starts the full stack as Compose project
# `boardsync-demo` on its own ports, waits until every service is healthy, then seeds it.
#
#   pnpm demo                        # = ./scripts/demo-up.sh  -> http://localhost:8095
#   pnpm demo:down                   # stop it and delete its data and backups
#
# Throwaway secrets come from .env.full.example; the Jira OAuth values there are placeholders,
# so the demo cannot reach Atlassian. Needs the frontend repo next to this one (or FRONTEND_CONTEXT).
# Runbook: docs/runbooks/demo.md
set -euo pipefail
cd "$(dirname "$0")/.."

export WEB_PORT="${DEMO_WEB_PORT:-8095}" BACKEND_PORT="${DEMO_BACKEND_PORT:-3015}"
# The seed registers 4 users from one address; keep the limits out of the demo's way.
export RATE_LIMIT_PER_MINUTE=1000 RATE_LIMIT_REGISTER=50 RATE_LIMIT_LOGIN=100
export DEMO_COMPOSE="docker compose -p boardsync-demo --env-file .env.full.example -f docker-compose.full.yml -f docker-compose.demo.yml"

if [[ "${1:-}" == "--down" ]]; then
  $DEMO_COMPOSE down -v
  exit 0
fi

start=$(date +%s)
echo "== building and starting boardsync-demo (waits for every healthcheck)"
$DEMO_COMPOSE up --build -d --wait
echo "== seeding"
node scripts/demo-seed.mjs "http://localhost:$WEB_PORT/api/v1"
echo "OK in $(($(date +%s) - start)) s: open http://localhost:$WEB_PORT and sign in as olena.owner@example.com / demo-password-2026"
