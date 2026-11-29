## MODIFIED Requirements

### Requirement: Password policy and storage
Passwords SHALL be between 8 and 72 characters and at most 72 bytes in UTF-8 (bcrypt ignores the rest), and SHALL be stored only as bcrypt hashes with a cost factor of at least 10 that is configurable.

#### Scenario: Short password
- **WHEN** the password has 7 characters
- **THEN** the response is 400 and no account is created

#### Scenario: Password longer than 72 bytes
- **WHEN** the password has 37 Cyrillic letters (74 bytes in UTF-8)
- **THEN** the response is 400 with the message `password must be at most 72 bytes in UTF-8` and no account is created

#### Scenario: Hash is not reversible plaintext
- **WHEN** an account is created
- **THEN** the stored value is a bcrypt hash using the configured cost and differs from the password
