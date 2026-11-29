# demo-environment Specification

## Purpose
Lets anyone start an isolated, seeded BoardSync demo with one command, next to other local stacks and without any traffic to a real Jira site.

## Requirements

### Requirement: One-command demo environment

`pnpm demo` (`scripts/demo-up.sh`) SHALL build and start the full stack as Compose project `boardsync-demo` on web port 8095 and backend port 3015, wait until every service is healthy and seed it, without changing any container, network, volume or image of the `boardsync-full` project.

#### Scenario: Start next to the full stack

- **WHEN** `boardsync-full` is running and a developer runs `pnpm demo`
- **THEN** `boardsync-demo` starts with its own containers, network, volumes and `:demo` images, every service becomes healthy, and `boardsync-full` keeps running unchanged

#### Scenario: Tear down

- **WHEN** the developer runs `pnpm demo:down`
- **THEN** the demo containers, network, database volume and backup volume are removed

#### Scenario: Missing prerequisite

- **WHEN** the frontend checkout is missing or Docker Compose is older than 2.24.4
- **THEN** `pnpm demo` exits with a one-line message before building anything

### Requirement: Realistic, idempotent seed

The seed SHALL create, through the public REST API, four users with the documented password, one board with members in the ADMIN, MEMBER and VIEWER roles, four columns, labels, cards with assignees and deadlines, and comments; cards SHALL carry `DEMO-*` Jira issue keys. Running the seed again SHALL not create duplicates.

#### Scenario: First run

- **WHEN** the seed runs against an empty demo database
- **THEN** the owner can log in with `olena.owner@example.com` / `demo-password-2026` and sees the demo board with its cards, six of them showing a `DEMO-*` key

#### Scenario: Second run

- **WHEN** the seed runs again
- **THEN** it logs the users in, reports that the board already exists and changes nothing

### Requirement: No real Jira traffic

The demo SHALL NOT be connected to any Jira site: it uses placeholder OAuth credentials and creates no Jira connection.

#### Scenario: Moving a Jira-keyed card

- **WHEN** a member moves a card with a `DEMO-*` key to another column
- **THEN** the move succeeds on the board and no request is sent to Atlassian
