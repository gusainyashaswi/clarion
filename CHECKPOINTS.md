# Checkpoints

| Stage | Scope | Status | Completed |
| --- | --- | --- | --- |
| 0 | Foundation | Complete | 2026-12-05 |
| 1 | Database | Complete | 2026-12-06 |
| 2 | Authentication | Not started | |
| 3 | Gmail integration | Not started | |
| 4 | Message processing | Not started | |
| 5 | AI intelligence | Not started | |
| 6 | Information management | Not started | |
| 7 | Search | Not started | |
| 8 | AI assistant | Not started | |
| 9 | Automation | Not started | |
| 10 | Google Chat | Not started | |
| 11 | Testing and hardening | Not started | |

## Stage 0 · Foundation

| Task | Scope | Commit reference | Status |
| --- | --- | --- | --- |
| 0.1 | Initialize the pnpm monorepo | `a3e2946` | Complete |
| 0.2 | Configure TypeScript builds | `50ec86b` | Complete |
| 0.3 | Add shared contracts and tests | Merge commit not found. Fast-forward commit `a69d21e` | Complete |
| 0.4 | Add the Express API and health route | `3cdad77` | Complete |
| 0.5 | Add the worker application | `aa37f6f` | Complete |
| 0.6 | Add environment validation | `eb085e2` | Complete |
| 0.7 | Add structured logging | `104a9d4` | Complete |
| 0.8 | Add centralized error handling | `6cb975e` | Complete |
| 0.9 | Add the readiness endpoint | `63e1fa6` | Complete |
| 0.10 | Verify the foundation and add checkpoints | This documentation commit | Complete |

The fresh clone of `main` at `63e1fa6` passed frozen installation, build,
typecheck, and all 24 tests. The API started on port 3100 and returned the
expected health, readiness, and 404 responses. Invalid `PORT` exited with
code 1. The worker started independently and exited with code 0 on SIGTERM.

## Stage 1 · Database

| Task | Scope | Commit reference | Status |
| --- | --- | --- | --- |
| 1.1 | Set up PostgreSQL and Prisma, including the test environment fix | `5c8ea2a`, `8c18e78` | Complete |
| 1.2 | Add user, profile, and session tables | `c670ad4` | Complete |
| 1.3 | Add source and source space tables | `10c0517` | Complete |
| 1.4 | Add message and attachment tables | `d8892a5` | Complete |
| 1.5 | Require message recipients and document the database | not found (this commit) | Complete |

The remaining tables are scheduled in their respective stages in [DATABASE.md](DATABASE.md).

## Pending issues

- The root `package.json` declares Node.js `>=22.12` because Vitest 5 requires it.
- Stage 11 must start Gmail restricted-scope verification before production.
- The readiness runner's logger argument is optional. The HTTP route passes the API logger.
- Message ownership is a known gap until Stage 3. The service layer must verify that a message's user matches its source owner.
