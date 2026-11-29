# Design

## Isolation from `boardsync-full`

The overlay uses Compose's `!reset` tag (Compose 2.24+) to drop `container_name` and the explicit `name:` of the network and volumes, so Compose derives them from the project name (`boardsync-demo-postgres-1`, `boardsync-demo_postgres_data`, ...). The backend and frontend images get a `:demo` tag so a demo build never replaces `boardsync-backend:full` / `boardsync-frontend:full`. The full compose file is not edited, so the running full stack is unaffected.

## Secrets

The demo reads `.env.full.example`. Its values are committed and public, which is acceptable only because the demo binds to localhost and holds sample data. Its `JIRA_CLIENT_ID`/`JIRA_CLIENT_SECRET` are placeholders, so "Connect Jira" fails at Atlassian's consent page and the server never gets a token.

## Seed

Through the API (validation and authorisation are exercised): register (or log in on 409), create the board with `jiraProjectKey=DEMO`, add a `Review` column, invite members (2 MEMBER, 1 VIEWER), 4 labels, 8 cards, 4 comments. Then one SQL transaction (`docker compose exec postgres psql`) sets `cards."jiraIssueKey"` on 6 cards and marks their comments `syncedToJira`. No `jira_connections` row exists, so a move of a `DEMO-*` card enqueues an outbox job that ends as `board not linked` in the sync log without any HTTP call.

Idempotency: if the owner already has a board with the demo title, the seed stops after logging the users in.

Rate limits are raised for the demo project only (the seed registers four users from one address).
