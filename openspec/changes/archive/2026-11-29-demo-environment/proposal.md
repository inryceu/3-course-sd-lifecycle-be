# Proposal

## Why

T-60 (KAN-71) closes the project: the final demonstration needs a stack that anyone can start with one command, already filled with realistic data, without touching the shared `boardsync-full` stack or the real Jira project. The release also needs a recorded restore drill on the final build and release notes for `v1.0.0`.

`docker-compose.full.yml` cannot simply be started a second time under another project name: it fixes container, network, volume and image names (`boardsync-full-*`), so a second project would collide with (or rebuild the images of) the running stack.

## What Changes

- `docker-compose.demo.yml`: an overlay for `docker-compose.full.yml` that resets the fixed container, network and volume names and tags the images `:demo`, so the stack runs as Compose project `boardsync-demo` next to `boardsync-full`.
- `scripts/demo-up.sh` (`pnpm demo`, `pnpm demo:down`): builds and starts the demo project on ports 8095 (web) and 3015 (backend), waits for every healthcheck, then seeds it. Uses the committed throwaway values of `.env.full.example`; the Jira OAuth values are placeholders, so the demo cannot reach Atlassian.
- `scripts/demo-seed.mjs`: idempotent seed through the public REST API (4 users with a documented password, one board with 4 columns, labels, members in every role, cards with assignees and deadlines, comments). Jira issue keys are set with SQL because no endpoint sets them; no Jira connection is created.
- `docs/runbooks/demo.md`: demo script and the recorded rehearsal; `docs/runbooks/db-restore.md`: drill log on the final build.
- `CHANGELOG.md`, `docs/releases/v1.0.0.md`, `package.json` version `1.0.0`. The PM creates the `v1.0.0` tag after the final merge to `main`.

## Capabilities

### New Capabilities

- `demo-environment`: one-command, isolated, seeded demo stack with no external Jira calls.

### Modified Capabilities

- None. `full-stack-compose` and `database-backup` are reused unchanged.

## Impact

- New files only plus two `package.json` scripts and the version bump; no application code, migration or API contract change.
- CI unaffected (the demo needs Docker and is run by hand).
