# Dependency Audit Exceptions

`pnpm audit` findings that are not fixed, each with a decision. Re-evaluated every 30 days (next review: **2026-12-29**) and whenever the Dependency Audit job fails.

## Gate

The `Dependency Audit` CI job (required check) runs two commands:

- `pnpm audit --prod --audit-level=high`: production dependencies (what the runtime image ships) must have no high or critical advisory.
- `pnpm audit --audit-level=critical`: development tooling must have no critical advisory.

Everything below that bar is listed here.

## Summary

Counts from `pnpm audit` on 2026-11-29. `pnpm audit` counts one finding per dependency path, so the totals exceed the number of advisories listed below.

| Scope | Critical | High | Moderate | Low |
|---|---|---|---|---|
| Production (`--prod`) before the release audit | 0 | 12 | 14 | 2 |
| Production (`--prod`) now | 0 | 0 | 6 | 0 |
| All (incl. dev) before the release audit | 0 | 46 | 45 | 12 |
| All (incl. dev) now | 0 | 34 | 37 | 10 |

76 distinct advisories remain: 6 reach production dependencies (all moderate), 70 are development-only (test, lint, build and Newman tooling that is not in the runtime image).

## Production dependencies

### file-type — 2 advisories

Via `@nestjs/common`, `@nestjs/config`, `@nestjs/core`, `@nestjs/event-emitter`, `@nestjs/jwt`, `@nestjs/passport`, `@nestjs/platform-express`, `@nestjs/platform-socket.io`, `@nestjs/swagger`, `@nestjs/throttler`, `@nestjs/typeorm`, `@nestjs/websockets`, `@nestjs/testing`. **Decision:** Accept. Reached only through `FileTypeValidator` in @nestjs/common; BoardSync has no upload endpoint and never sniffs file types. @nestjs/common 10.4.22 pins file-type 20.4.1; forcing 21.x on it is untested, so wait for Nest 11.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1114301 | CVE-2026-31808 | Moderate | 20.4.1 | file-type affected by infinite loop in ASF parser on malformed input with zero-size sub-header |
| 1114726 | CVE-2026-32630 | Moderate | 20.4.1 | file-type: ZIP Decompression Bomb DoS via [Content_Types].xml entry |

### @nestjs/core — 1 advisory

Via `@nestjs/core`, `@nestjs/event-emitter`, `@nestjs/platform-express`, `@nestjs/platform-socket.io`, `@nestjs/swagger`, `@nestjs/throttler`, `@nestjs/typeorm`, `@nestjs/websockets`, `@nestjs/testing`. **Decision:** Accept. SSE event injection through `SseStream`; BoardSync has no `@Sse()` endpoint (realtime uses Socket.IO). Fixed only in Nest 11, a major upgrade of every @nestjs package; revisit with that migration.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1117063 | CVE-2026-35515 | Moderate | 10.4.22 | @nestjs/core Improperly Neutralizes Special Elements in Output Used by a Downstream Component ('Injection') |

### uuid — 1 advisory

Via `newman`, `@nestjs/typeorm`. **Decision:** Accept. Only v3/v5/v6 with a caller buffer are affected; BoardSync code uses `crypto.randomUUID()` and never imports uuid.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1119441 | CVE-2026-41907 | Moderate | 8.3.2, 3.4.0, 9.0.1 | uuid: Missing buffer bounds check in v3/v5/v6 when buf is provided |

### glob — 1 advisory

Via `@nestjs/cli`, `@nestjs/typeorm`, `typeorm`. **Decision:** Accept. typeorm uses glob only for entity/migration paths from our own config, @nestjs/cli only at build time; no user-controlled patterns or `glob -c`.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1244013 | CVE-2026-118773 | Moderate | 10.4.5, 10.5.0 | Glob: AbortSignal cancellation bypass allows post-timeout filesystem traversal |

### minimatch — 1 advisory

Via `@nestjs/typeorm`, `typeorm`, `@nestjs/cli`, `@typescript-eslint/eslint-plugin`, `@typescript-eslint/parser`, `depcheck`. **Decision:** Accept. Patterns come only from our own config (typeorm), lint and build tooling; no user-controlled glob patterns.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1244623 | CVE-2026-118764 | Moderate | 9.0.9, 9.0.3, 7.4.9 | minimatch has potential denial of service via globparts amplification |

## Development-only dependencies

### node-forge — 28 advisories

Via `newman`. **Decision:** Accept (dev only). Pulled by newman/postman-runtime; Newman runs our own collection against the local compose stack in CI, no untrusted certificates or signatures.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1110996 | CVE-2025-66031 | High | 1.3.1 | node-forge has ASN.1 Unbounded Recursion |
| 1110998 | CVE-2025-12816 | High | 1.3.1 | node-forge has an Interpretation Conflict vulnerability via its ASN.1 Validator Desynchronization |
| 1115545 | CVE-2026-33896 | High | 1.3.1 | Forge has a basicConstraints bypass in its certificate chain verification (RFC 5280 violation) |
| 1115546 | CVE-2026-33895 | High | 1.3.1 | Forge has signature forgery in Ed25519 due to missing S > L check |
| 1115548 | CVE-2026-33891 | High | 1.3.1 | Forge has Denial of Service via Infinite Loop in BigInteger.modInverse() with Zero Input |
| 1115612 | CVE-2026-33894 | High | 1.3.1 | Forge has signature forgery in RSA-PKCS due to ASN.1 extra field   |
| 1240912 | CVE-2026-85393 | High | 1.3.1 | node-forge RSA PKCS#1 v1.5 signature verification accepts extra nested DigestAlgorithm elements |
| 1244017 | CVE-2026-118779 | High | 1.3.1 | Forge: Regular expression denial of service in PEM decoding (pem.decode) |
| 1244021 | CVE-2026-118782 | High | 1.3.1 | Forge: PKCS#12 MAC forgery and constant-key PBE via zero iteration count |
| 1244022 | CVE-2026-119188 | High | 1.3.1 | Forge: Denial of service in TLS record processing via a record interleaved with a fragmented handshake message |
| 1244023 | CVE-2026-119187 | High | 1.3.1 | Forge: Denial of service in TLS record processing via call stack exhaustion |
| 1244024 | CVE-2026-119190 | High | 1.3.1 | Forge: X.509 basicConstraints bypass in verifyCertificateChain() via deprecated extension OIDs 2.5.29.10 and 2.5.29.13 |
| 1245928 | CVE-2026-119191 | High | 1.3.1 | Forge: ASN.1 resource exhaustion via BIT STRING decoding in asn1.fromDer |
| 1245929 | CVE-2026-119192 | High | 1.3.1 | Forge: RSA PKCS#1 v1.5 signature forgery via non-canonical DigestInfo encoding |
| 1111068 | CVE-2025-66030 | Moderate | 1.3.1 | node-forge is vulnerable to ASN.1 OID Integer Truncation |
| 1244015 | CVE-2026-118777 | Moderate | 1.3.1 | Forge: Prototype Pollution in forge.http cookie handling via a malicious Set-Cookie |
| 1244016 | CVE-2026-118778 | Moderate | 1.3.1 | Forge: TLS client crash when the server sends no certificate |
| 1244020 | CVE-2026-119186 | Moderate | 1.3.1 | Forge: AES-GCM authentication bypass via unvalidated tagLength option |
| 1245927 | CVE-2026-119189 | Moderate | 1.3.1 | Forge: X.509 pathLenConstraint not enforced by verifyCertificateChain() for CA certificates without keyUsage |
| 1246032 | CVE-2026-125332 | Moderate | 1.3.1 | Forge: TLS client crash on an unsupported ServerHello compression method |
| 1246033 | CVE-2026-125333 | Moderate | 1.3.1 | Forge: ReDoS in forge.http response header and cookie trimming |
| 1246034 | CVE-2026-125334 | Moderate | 1.3.1 | Forge: TLS client crash on a handshake record received without a session |
| 1244014 | CVE-2026-118775 | Low | 1.3.1 | Forge: ASN.1 OID first arc truncation in asn1.oidToDer |
| 1244018 | CVE-2026-118781 | Low | 1.3.1 | Forge: Denial of Service via infinite loop in BigInteger.modInverse() with negative input (incomplete fix of CVE-2026-33891) |
| 1244019 | CVE-2026-118780 | Low | 1.3.1 | Forge: verifyCertificateChain() removes trusted CA certificates with the same subject from the CA store |
| 1245925 | CVE-2026-118774 | Low | 1.3.1 | Forge: Certificate signature verified with the issuer's RSA signature scheme |
| 1245926 | CVE-2026-118776 | Low | 1.3.1 | Forge: Incomplete PKCS#7 padding validation in AES/DES CBC and ECB decryption |
| 1246031 | CVE-2026-125335 | Low | 1.3.1 | Forge: Ed25519 signature verification accepts small-order public keys |

### axios — 23 advisories

Via `jest-openapi`. **Decision:** Accept (dev only). Pulled by jest-openapi 0.14 (latest) to load a spec from a URL; our e2e loads `docs/api/openapi.yaml` from disk and makes no axios requests.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1111034 | CVE-2025-27152 | High | 0.21.4 | axios Requests Vulnerable To Possible SSRF and Credential Leakage via Absolute URL |
| 1117575 | CVE-2026-42043 | High | 0.21.4 | Axios: Incomplete Fix for CVE-2025-62718 — NO_PROXY Protection Bypassed via RFC 1122 Loopback Subnet (127.0.0.0/8) in Axios 1.15.0 |
| 1117590 | CVE-2026-42033 | High | 0.21.4 | Axios: Prototype Pollution Gadgets - Response Tampering, Data Exfiltration, and Request Hijacking |
| 1117592 | CVE-2026-42035 | High | 0.21.4 | Axios: Header Injection via Prototype Pollution |
| 1117857 | CVE-2026-25639 | High | 0.21.4 | Axios is Vulnerable to Denial of Service via __proto__ Key in mergeConfig |
| 1120546 | CVE-2026-44496 | High | 0.21.4 | Axios: Regular Expression Denial of Service (ReDoS) via Cookie Name Injection |
| 1120644 | CVE-2026-44487 | High | 0.21.4 | Axios: Proxy-Authorization Credential Leak to Origin Server Across HTTP-to-HTTPS Redirect in Axios Node.js HTTP Adapter |
| 1120646 | CVE-2026-44486 | High | 0.21.4 | Axios: Proxy-Authorization header leaks to redirect target when proxy is re-evaluated to direct connection |
| 1120648 | CVE-2026-44495 | High | 0.21.4 | axios Vulnerable to Credential Theft and Response Hijacking via Prototype Pollution Gadget in Config Merge |
| 1123825 | CVE-2026-44492 | High | 0.21.4 | axios's shouldBypassProxy does not recognize IPv4-mapped IPv6 addresses, allowing NO_PROXY bypass (incomplete fix for CVE-2025-62718) |
| 1097679 | CVE-2023-45857 | Moderate | 0.21.4 | Axios Cross-Site Request Forgery Vulnerability |
| 1116672 | CVE-2025-62718 | Moderate | 0.21.4 | Axios has a NO_PROXY Hostname Normalization Bypass that Leads to SSRF |
| 1117573 | CVE-2026-42041 | Moderate | 0.21.4 | Axios: Authentication Bypass via Prototype Pollution Gadget in `validateStatus` Merge Strategy |
| 1117582 | CVE-2026-42038 | Moderate | 0.21.4 | Axios: no_proxy bypass via IP alias allows SSRF |
| 1117586 | CVE-2026-42034 | Moderate | 0.21.4 | Axios' HTTP adapter-streamed uploads bypass maxBodyLength when maxRedirects: 0 |
| 1117588 | CVE-2026-42036 | Moderate | 0.21.4 | Axios: HTTP adapter streamed responses bypass maxContentLength |
| 1117594 | CVE-2026-42042 | Moderate | 0.21.4 | Axios: XSRF Token Cross-Origin Leakage via Prototype Pollution Gadget in `withXSRFToken` Boolean Coercion |
| 1119403 | CVE-2026-40175 | Moderate | 0.21.4 | Axios has Unrestricted Cloud Metadata Exfiltration via Header Injection Chain |
| 1120124 | CVE-2026-42039 | Moderate | 0.21.4 | Axios: unbounded recursion in toFormData causes DoS via deeply nested request data |
| 1120651 | CVE-2026-44490 | Moderate | 0.21.4 | axios has DoS & Header Injection via Prototype Pollution Read-Side Gadgets in axios merge functions |
| 1147948 | CVE-2026-67316 | Moderate | 0.21.4 | Axios: Prototype pollution gadgets can alter axios request construction |
| 1153181 | CVE-2026-67319 | Moderate | 0.21.4 | Axios: Nested axios option objects can consume polluted prototype values |
| 1117579 | CVE-2026-42040 | Low | 0.21.4 | Axios: Null Byte Injection via Reverse-Encoding in AxiosURLSearchParams |

### minimatch — 3 advisories

Via `@typescript-eslint/eslint-plugin`, `@typescript-eslint/parser`. **Decision:** Accept. Patterns come only from our own config (typeorm), lint and build tooling; no user-controlled glob patterns.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1113465 | CVE-2026-26996 | High | 9.0.3 | minimatch has a ReDoS via repeated wildcards with non-matching literal in pattern |
| 1113544 | CVE-2026-27903 | High | 9.0.3 | minimatch has ReDoS: matchOne() combinatorial backtracking via multiple non-adjacent GLOBSTAR segments |
| 1113552 | CVE-2026-27904 | High | 9.0.3 | minimatch ReDoS: nested *() extglobs generate catastrophically backtracking regular expressions |

### tmp — 2 advisories

Via `@nestjs/cli`. **Decision:** Accept (dev only). @nestjs/cli (inquirer); used only by `nest new`/generate prompts on a developer machine.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1120654 | CVE-2026-44705 | High | 0.0.33 | tmp has Path Traversal via unsanitized prefix/postfix that enables directory escape |
| 1109537 | CVE-2025-54798 | Low | 0.0.33 | tmp allows arbitrary temporary file / directory write via symbolic link `dir` parameter |

### flatted — 2 advisories

Via `newman`. **Decision:** Accept (dev only). newman sandbox; parses only our own collection.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1114526 | CVE-2026-32141 | High | 3.2.6 | flatted vulnerable to unbounded recursion DoS in parse() revive phase |
| 1241196 | CVE-2026-33228 | High | 3.2.6 | Prototype Pollution via parse() in NodeJS flatted |

### picomatch — 2 advisories

Via `@nestjs/cli`, `@nestjs/schematics`. **Decision:** Accept (dev only). @nestjs/cli / Angular devkit at build time; no user-controlled patterns.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1115554 | CVE-2026-33671 | High | 4.0.1 | Picomatch has a ReDoS vulnerability via extglob quantifiers |
| 1115551 | CVE-2026-33672 | Moderate | 4.0.1 | Picomatch: Method Injection in POSIX Character Classes causes incorrect Glob Matching |

### glob — 1 advisory

Via `@nestjs/cli`. **Decision:** Accept. typeorm uses glob only for entity/migration paths from our own config, @nestjs/cli only at build time; no user-controlled patterns or `glob -c`.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1109842 | CVE-2025-64756 | High | 10.4.5 | glob CLI: Command injection via -c/--cmd executes matches with shell:true |

### underscore — 1 advisory

Via `newman`. **Decision:** Accept (dev only). newman (httpntlm); NTLM auth is not used.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1117689 | CVE-2026-27601 | High | 1.12.1 | Underscore has unlimited recursion in _.flatten and _.isEqual, potential for DoS attack |

### @faker-js/faker — 1 advisory

Via `newman`. **Decision:** Accept (dev only). newman/postman-collection; the collection uses no `helpers.fake` templates from untrusted input.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1158500 | CVE-2026-73231 | High | 5.5.3 | Faker: helpers.fake exploitable into arbritary code execution |

### qs — 2 advisories

Via `newman`. **Decision:** Accept (dev only). qs 6.5 inside newman (postman-request); production qs is pinned to ~6.16.1 by an override.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1113719 | CVE-2025-15284 | Moderate | 6.5.5 | qs's arrayLimit bypass in its bracket notation allows DoS via memory exhaustion |
| 1158507 | CVE-2026-82417 | Moderate | 6.5.5 | qs: Denial of Service via Attacker Controlled isBuffer |

### jose — 1 advisory

Via `newman`. **Decision:** Accept (dev only). newman/postman-runtime; no JWE decryption.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1096835 | CVE-2024-28176 | Moderate | 4.14.4 | jose vulnerable to resource exhaustion via specifically crafted JWE with compressed plaintext |

### ajv — 1 advisory

Via `@nestjs/cli`, `@nestjs/schematics`. **Decision:** Accept (dev only). @nestjs/cli schematics; no `$data` schemas from untrusted input.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1113715 | CVE-2025-69873 | Moderate | 8.12.0 | ajv has ReDoS when using `$data` option |

### csv-parse — 1 advisory

Via `newman`. **Decision:** Accept (dev only). newman iteration data; no CSV data files are used.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1193670 | CVE-2026-85063 | Moderate | 4.16.3 | node-csv: Prototype replacement still reachable via columns path |

### webpack — 2 advisories

Via `@nestjs/cli`. **Decision:** Accept (dev only). @nestjs/cli; the build uses tsc, not webpack `buildHttp`.

| Advisory | CVE / GHSA | Severity | Version | Title |
|---|---|---|---|---|
| 1113041 | CVE-2025-68458 | Low | 5.97.1 | webpack buildHttp: allowedUris allow-list bypass via URL userinfo (@) leading to build-time SSRF behavior |
| 1113042 | CVE-2025-68157 | Low | 5.97.1 | webpack buildHttp HttpUriPlugin allowedUris bypass via HTTP redirects → SSRF + cache persistence |

## Fixed

| Module | From | To | How | Advisories fixed |
|--------|------|----|-----|------------------|
| `body-parser` | 1.20.4 | 1.20.9 | `pnpm.overrides` | DoS via trailing bytes after a compressed body (High), invalid `limit` disables size enforcement (Low) |
| `multer` | 2.0.2 | 2.5.0 | `pnpm.overrides` | 8 DoS advisories (High), aborted-upload cleanup (Moderate), fileFilter race (Low) |
| `js-yaml` (4.x) | 4.1.0 | 4.3.2 | `pnpm.overrides` | 3 quadratic-CPU advisories (High), merge prototype pollution and merge DoS (Moderate) |
| `lodash` | 4.17.21 | 4.18.x | `pnpm.overrides` | `_.template` code injection (High), `_.unset`/`_.omit` prototype pollution (Moderate) |
| `qs` (6.7–6.16.0) | 6.14.3 | 6.16.x | `pnpm.overrides` | 4 parse/stringify DoS and array-limit advisories (Moderate) |
| `handlebars` | | ^4.7.10 | `pnpm.overrides` (KAN-67) | handlebars RCE (Critical) |
| `bcrypt` | 5.1.1 | 6.0.0 | upgrade | tar Gzip bomb (Critical) |
| `ts-jest` | 29.1.1 | 29.4.15 | upgrade | handlebars RCE (Critical) |
| `joi` | 18.2.9 | 18.3.2 | upgrade | DoS (High) |
