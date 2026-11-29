# Demo runbook (T-60)

One command starts a seeded BoardSync next to any other local stack:

```bash
pnpm demo          # = ./scripts/demo-up.sh; build, start, wait for health, seed -> http://localhost:8095
pnpm demo:down     # remove the demo containers, network, data and backups
```

Needs Docker (Compose 2.24.4 or newer), Node 22 and the frontend repository next to this one (`../3-course-sd-lifecycle-fe`, or set `FRONTEND_CONTEXT`). On Windows run it from Git Bash or WSL (`pnpm demo` calls `bash`). The script stops at once, with a message, when the frontend checkout is missing or Compose is older than 2.24.4. The web port is published on all interfaces and the secrets are the committed placeholders, so use the demo on a trusted network only. Nothing else: the demo uses the committed throwaway values of `.env.full.example`.

## What you get

|                 |                                                                                                                                                                                                                                         |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compose project | `boardsync-demo` (`docker-compose.full.yml` + `docker-compose.demo.yml`); containers `boardsync-demo-*-1`, its own network and volumes, images `boardsync-backend:demo` / `boardsync-frontend:demo`. It never touches `boardsync-full`. |
| Web UI / API    | http://localhost:8095, http://localhost:8095/api/v1, Swagger at `/api/v1/docs`                                                                                                                                                          |
| Backend direct  | http://127.0.0.1:3015/api/v1                                                                                                                                                                                                            |
| Ports           | `DEMO_WEB_PORT` / `DEMO_BACKEND_PORT` move them                                                                                                                                                                                         |
| Rate limits     | raised (1000/min, register 50, login 100 per 5 min) so the seed and a live demo never hit 429                                                                                                                                           |
| Jira            | **not connected.** OAuth client id/secret are placeholders, no `jira_connections` row exists. The `DEMO-*` keys are sample data.                                                                                                        |

### Seed data (`scripts/demo-seed.mjs`)

All users have the password **`demo-password-2026`**.

| User                                        | Role on the demo board |
| ------------------------------------------- | ---------------------- |
| `olena.owner@example.com` (Olena Kovalenko) | ADMIN (owner)          |
| `taras.dev@example.com` (Taras Shevchuk)    | MEMBER                 |
| `iryna.qa@example.com` (Iryna Bondar)       | MEMBER                 |
| `max.viewer@example.com` (Max Melnyk)       | VIEWER                 |

Board **"BoardSync demo - Release 1.0"** (`jiraProjectKey` `DEMO`): columns To Do, In Progress, Review, Done; labels backend, frontend, bug, devops; 8 cards with assignees, deadlines (one overdue, one due within 24 h so a reminder fires) and labels, 6 of them with keys `DEMO-1`..`DEMO-9`; 4 comments, those on keyed cards shown as "Synced to Jira".

Everything is created through the REST API, so it passes the normal validation and permission checks. Only the Jira issue keys (and the "synced" flag of their comments) are written with one SQL transaction, because no endpoint sets them: in production they come from a Jira import.

The seed is idempotent: on a second run it logs the users in, sees the board and stops. The check is "a board with this title exists", so after a run that died midway the seed reports "nothing to do" on a half-filled board. To start over (also after a failed first run): `pnpm demo:down && pnpm demo`.

## Demo script (about 10 minutes)

1. **Sign in** at http://localhost:8095 as `olena.owner@example.com`. The board list shows the demo board; open it. Point out the `Live` indicator (Socket.IO connected), the `DEMO-*` keys, deadline badges (the overdue bug card) and assignees.
2. **Realtime.** Open a private window, sign in as `taras.dev@example.com`, open the same board. Move "Export board as CSV" to In Progress in one window; it moves in the other one without a reload.
3. **Card panel.** Click "Fix: card order jumps after a fast double move": Jira key, labels, assignee, deadline, the comment thread with "Synced to Jira". Add a comment from Taras' window; it appears in Olena's.
4. **Members and roles.** "Members (4)": change Iryna's role, show that Olena is the only ADMIN. Sign in as `max.viewer@example.com`: the board is read-only (no add, edit or move).
5. **Notifications.** About a minute after seeding, Olena's bell shows the deadline reminder for "Rotate the webhook secret" (due within 24 h). A dead-lettered Jira move (step 6) also lands there as "Jira sync failed".
6. **Jira sync (explained, not live).** "Jira Sync" shows the connect flow; the demo is deliberately not connected. Moving a `DEMO-*` card is recorded in the sync log as `board_not_linked` ("Connect this board to Jira first") and the outbox job is dead-lettered at once; no request leaves the machine. For a live Jira walkthrough use the team's sandbox (`docs/jira-sandbox.md`), not this stack.
7. **Operations.** `docker compose -p boardsync-demo ps` (all healthy), the backup service and the restore drill (`docs/runbooks/db-restore.md`).

## Rehearsal record

Rehearsed on 2026-11-29 on Windows 11 + Docker Desktop (Compose v2.39.2), backend `dev` at `1d3dc68` plus this change, frontend `dev` at `87835bd`, with `boardsync-full` running alongside the whole time (unaffected).

| Step                                                                            | Result                                                                                                                                     |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm demo`, first run (images built, seed)                                     | OK, **76 s** end to end; all four services healthy; seed: 4 users, 4 columns, 8 cards (6 keyed), 4 labels, 4 comments                      |
| `pnpm demo`, second run                                                         | OK, **38 s**; seed reported "already exists; nothing to do"; no duplicates                                                                 |
| `pnpm demo:down` then `pnpm demo` (fresh volumes, cached images)                | OK, **33 s**                                                                                                                               |
| Realtime: a move by Taras (REST) seen in Olena's open board (headless Chromium) | 53 ms                                                                                                                                      |
| Deadline reminder for the due-soon card in Olena's notifications                | `deadline.reminder` for "Rotate the webhook secret" within the first 60 s reminder tick                                                    |
| Viewer session (Max)                                                            | `Your role: VIEWER`, no "Add" buttons                                                                                                      |
| Sign-in to board with cards in headless Chromium (Playwright)                   | 1.6 s; screenshots below                                                                                                                   |
| Member moves a `DEMO-7` card (REST)                                             | 200; sync log `FAILED` "Connect this board to Jira first", outbox job `DEAD` after 1 attempt, `jira_connections` = 0, no Atlassian request |
| Viewer creates a card (REST)                                                    | 403                                                                                                                                        |
| Backup and restore drill on the demo project                                    | OK, see `docs/runbooks/db-restore.md`, "Drill log"                                                                                         |
| `pnpm demo:down`                                                                | OK; containers, network and volumes removed                                                                                                |

![Demo board](img/demo-board.png)

![Card panel with mirrored comments](img/demo-card.png)
