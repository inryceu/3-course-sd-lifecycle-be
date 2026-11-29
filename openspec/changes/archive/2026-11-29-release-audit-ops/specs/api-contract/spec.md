## ADDED Requirements

### Requirement: Contract matches served routes
Every operation in `docs/api/openapi.yaml` SHALL be served by the backend and every served REST route SHALL be documented. `POST /jira/mappings` SHALL NOT be part of the contract; card ↔ issue links are created by `POST /jira/import` and read with `GET /jira/mappings`.

#### Scenario: Route parity
- **WHEN** the e2e suite compares the application's registered routes with the operations in `docs/api/openapi.yaml`
- **THEN** both sets are equal
