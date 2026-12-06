# Checkpoints

| Stage | Scope | Status | Completed |
| --- | --- | --- | --- |
| 0 | Foundation | Complete | 2026-12-05 |
| 1 | Database | Complete | 2026-12-06 |
| 2 | Authentication | Complete | 2026-12-06 |
| 3 | Gmail integration | Complete | 2026-12-06 |
| 4 | Message processing | Complete | 2026-12-06 |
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

## Stage 2 · Authentication

| Task | Scope | Commit reference | Status |
| --- | --- | --- | --- |
| 2.1 | Add user registration | `87df0d0` | Complete |
| 2.2 | Add login, sessions, logout, and current user | `8c80803` | Complete |
| 2.3 | Connect Google accounts with OAuth | `d8cf8c1` | Complete |
| 2.3.1 | Add the development test page | `b7e5f67` | Complete |
| 2.4 | List, disconnect, and refresh Google accounts | `b867ceb` | Complete |
| 2.5 | Verify a fresh clone and document Google accounts | not found (this commit) | Complete |

A fresh clone of `main` at `b867ceb` passed frozen installation, build,
typecheck, and all 113 tests with no skips. Development and production API
smoke checks passed, the worker exited cleanly on SIGTERM, and invalid `PORT`
configuration was rejected.

## Stage 3 · Gmail integration

| Task | Scope | Commit reference | Status |
| --- | --- | --- | --- |
| 3.1 | Add sync checkpoint and run tables | `28235c0` | Complete |
| 3.2 | Add the Gmail client and message normalizer | `32e2f0c` | Complete |
| 3.3 | Add and verify initial Gmail sync | `5f6cad2` | Complete on 2026-12-06 |
| 3.3.1 | Add safe Gmail failure diagnostics | `db3a525` | Merged into `main` |
| 3.3.2 | Record the live initial sync result | `b767e8b` | Complete |
| 3.4 | Add incremental Gmail sync | `0818ed6` | Complete |
| 3.4.1 | Preserve the original initial sync time during cursor backfill | `6bb1642` | Complete |

### Live initial sync result

Run `44233735-c13e-44e0-9670-962bb643d4f3` succeeded with trigger `manual`.
It fetched **135** messages and stored **135**. It started at
`2026-12-06 11:58:21.954 UTC` and finished at `2026-12-06 11:59:36.655 UTC`,
a duration of **74.701 seconds** computed from the recorded timestamps.

After this run, the checkpoint had `initialSyncCompletedAt` and
`lastSuccessfulSyncAt` set to `2026-12-06 11:58:21.954 UTC`. The history cursor
was still unset.

### Live incremental sync result

The windowed run started at `2026-12-06 12:26:59.728 UTC` and fetched **134**
messages, storing **0**. It captured the first Gmail history cursor. The
backfill overwrote the original `initialSyncCompletedAt`. Task 3.4.1 fixed the
backfill and restored the original timestamp in the local database.

The live Gmail incremental run `02b7aa7b-7bf8-4f88-b9f5-f2404423e01e` succeeded
with trigger `manual`. It fetched **1** message and stored **1**. It started at
`2026-12-06 12:39:20.322 UTC` and finished at `2026-12-06 12:39:21.962 UTC`,
a duration of **1.640 seconds** computed from the recorded timestamps.

The checkpoint kept `initialSyncCompletedAt` at `2026-12-06 11:58:21.954 UTC`
and recorded `lastHistoryId`. Its `lastSuccessfulSyncAt` was
`2026-12-06 12:39:20.322 UTC`, the run's start time.

### Failed attempts before the diagnostic build

| Started at (UTC) | Status | Trigger | Messages fetched | Messages stored | Error code |
| --- | --- | --- | --- | --- | --- |
| 2026-12-06 11:48:04.802 | failed | manual | 135 | 0 | `GMAIL_REQUEST_FAILED` |
| 2026-12-06 11:48:34.998 | failed | manual | 135 | 0 | `GMAIL_REQUEST_FAILED` |

The message repository now verifies source ownership before inserting a batch.
The ownership test confirms that a mismatched row rejects the entire batch.

## Stage 4 · Message processing

| Task | Scope | Merge commit | Status |
| --- | --- | --- | --- |
| 4.1 | Add processing state and a development summary | `80f49ba` | Complete |
| 4.2 | Extract and store message URLs | `6a59a93` | Complete |
| 4.3 | Persist attachment metadata | `3113ab1` | Complete |
| 4.4 | Add processing transitions and resumable reprocessing | `d13cf39` | Complete |
| 4.5 | Add the parsing fixture corpus | `cd8f13d` | Complete |

Task 4.1 added processing status, a processed timestamp, and a normalizer
version. The 136 existing messages were pending at processing version 0 before
Task 4.4 reprocessed them.

Task 4.2 extracts URLs and removes trackers from stored link records. Message
content preserves visible text as sent. Task 4.3 stores attachment metadata
for new messages without downloading attachment data.

Task 4.4 marks new sync messages processed in the same transaction as their
URLs and checkpoint. Its resumable script processed all 136 existing messages
and produced 488 URL rows. The second run reported
`scanned 0, processed 0, failed 0`.

Task 4.5 added eight documented synthetic fixtures. The newsletter exposed an
incorrect expectation. Its expected visible text and URL offsets were
corrected, and the test now compares content exactly with the expectation in
place of banning tracking text in content. Cleaned URL records are checked
separately.

| Local state at closeout | Count |
| --- | ---: |
| Messages processed at version 1 | 136 |
| URL rows | 488 |
| Attachment rows | 0 |
| URL ownership mismatches | 0 |

## Stage 5 · AI intelligence

### Classifier comparison

Comparison date **2026-12-06**.

- Local `qwen3:8b` with thinking off scored **7 of 8**. It returned
  `general` for every fixture, missed the newsletter, and returned
  confidence `0.00` for most fixtures.
- Gemini `gemini-3.5-flash-lite` scored **7 of 8**. It identified the
  newsletter correctly, returned confidence values from `0.50` to `1.00`,
  and missed `forwarded-thread` by labeling it `action_required`.
- During the comparison, `gemini-2.5-flash` was unavailable to new keys
  and returned HTTP 404. The working model was `gemini-3.5-flash-lite`.
- The answer key has eight fixtures, including one promotional case.
- The privacy decision for real mail is still open.

## Stage 6 · Information extraction and records

Task 6.2.1 scanned 36 messages with event extractor version 3. It extracted
28, skipped 8, and had zero failures. Version 1 and 2 event rows remain as
history and are excluded from record builds.

The first event record build created 28 records, skipped 0, and flagged 8.
The second build created, skipped, and flagged 0. There are 20 records with
review status `ok` and 8 with `possible_duplicate`, with zero source-message
ownership mismatches.

From extractor version 2 onward, event start times are converted from local
time and stored in UTC. The five-row check sampled the stored timestamps.

The opportunity pair flagged as a possible duplicate was reviewed and
confirmed to be an update of the same opportunity. Both records retain
`possible_duplicate` review status. A separate “update of” relationship is
deferred.

## Pending issues

- The root `package.json` declares Node.js `>=22.12` because Vitest 5 requires it.
- Stage 11 must start Gmail restricted-scope verification before production.
- The readiness runner's logger argument is optional. The HTTP route passes the API logger.
- Google refresh tokens for external Testing-mode apps with Gmail scopes expire after about seven days. The December 5, 2026 authorization is subject to that limit. Reconnect to renew access. [Google refresh-token expiration](https://developers.google.com/identity/protocols/oauth2#expiration)
- Developer-run live Google disconnect and reconnect are not yet confirmed. Automated revocation and reconnect checks use mocked Google responses.
- The failed attempts before the diagnostic build have no recorded HTTP status or Gmail error reason. Task 3.3.1 added both diagnostics and verified them with mocked Gmail responses.
- One live initial sync succeeded. Retry behavior under real Gmail rate limits is still unverified.
- ISO-8859-1 and other non-UTF-8 bodies are decoded incorrectly. The charset fixture documents the limitation. A later stage will add charset-aware decoding.
- Stored content keeps visible tracking-looking text by design. Content redaction is deferred and would require a normalizer version bump and reprocessing.
- Attachment metadata is stored for new messages from Task 4.3 onward. Earlier messages have no attachment rows. Backfilling is deferred unless a later stage needs it.
- Gmail sync stores added messages. Deletions and label changes are out of scope.
- Scheduled processing and sync are deferred to Stage 9.
