## ADDED Requirements

### Requirement: Socket closed when the access token expires
The server SHALL remember the `exp` of the access token verified at the handshake and, when it passes, SHALL send `auth.expired` with `{ expiredAt }` to the socket and disconnect it. A socket that disconnects earlier SHALL leave no pending expiry action.

#### Scenario: Token expires while connected
- **WHEN** a client connected with a token that expires in 2 seconds stays connected for 2 seconds
- **THEN** it receives `auth.expired` and the server closes the socket

#### Scenario: Client disconnects first
- **WHEN** the client disconnects before the token expires
- **THEN** no `auth.expired` is sent and no disconnect is attempted later
