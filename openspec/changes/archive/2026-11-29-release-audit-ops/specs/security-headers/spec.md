## ADDED Requirements

### Requirement: Swagger UI off in production by default
The backend SHALL serve Swagger UI at `<API_PREFIX>/docs` only when `SWAGGER_ENABLED` is `true`, or when `SWAGGER_ENABLED` is unset and `NODE_ENV` is not `production`.

#### Scenario: Production without the flag
- **WHEN** the backend runs with `NODE_ENV=production` and no `SWAGGER_ENABLED`
- **THEN** `GET /api/v1/docs` returns 404

#### Scenario: Explicitly enabled
- **WHEN** the backend runs with `NODE_ENV=production` and `SWAGGER_ENABLED=true`
- **THEN** Swagger UI is served

#### Scenario: Development default
- **WHEN** `NODE_ENV` is `development` and `SWAGGER_ENABLED` is unset
- **THEN** Swagger UI is served
