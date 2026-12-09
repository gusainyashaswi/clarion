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

**Complete · 2026-12-07** · 366 tests passed, 0 skipped.

| Completed task | Merge commit |
| --- | --- |
| 6.1 · Event and opportunity extraction | `87aa71d` |
| 6.1.1 · Time-zone conversion | `2541223` |
| 6.1.2 · Opportunity validation diagnosis | not found |
| 6.1.3 · Date-only deadlines | `bdaf30e` |
| 6.2 · Event and opportunity records | `098b454` |
| 6.2.1 · Event extraction and record run | `693786e` |
| 6.3 · Records API and review actions | `01a46e3` |
| 6.4 · Record corrections | `f80fc01` |

Extractor version 3 was used for both kinds. Versions 1 and 2 remain as
history and are excluded from record builds.

| Kind | Extracted | Skipped | Failed | Records | Possible duplicates |
| --- | ---: | ---: | ---: | ---: | ---: |
| Event | 28 | 8 | 0 | 28 | 8 |
| Opportunity | 20 | 4 | 0 | 20 | 1 |

The developer reviewed all nine flags and confirmed they represented reminders
or updates to earlier mail. The records remain separate and retain their flags.
Both record types had zero source ownership mismatches.

Local times are converted to UTC in code with Asia/Kolkata as the default.
The conversion was checked on the five sampled rows and developer-confirmed
events. Date-only deadlines are stored as calendar dates, and the developer
verified four opportunities. The developer manually verified the Deck the
Pixels deadline and the Learner Creator Program name and deadline.

The records API and development page show upcoming records and hide flagged
duplicates by default. Only the record owner can retrieve source details.

Corrections are stored alongside the extracted values, which are preserved.
Reverts retain history. Deadline exclusivity holds after each correction,
and zero opportunity records had both deadline fields set at closeout.

One active opportunity name correction replaces the letter-spaced Learner
Creator Program name. Two earlier opportunity name corrections were reverted
during testing and remain in history. No event corrections are stored.

## Stage 7 · Search

**Complete · 2026-12-07** · 393 tests passed, 0 skipped.

| Completed task | Merge commit |
| --- | --- |
| 7.1 · Full-text index and owner-scoped message search | `65fc926` |
| 7.2 · Structured search filters | `0d1bd5f` |
| 7.3 · Search endpoint with plain-text excerpts | `3b09e57` |

Task 6.1.2 was diagnosis-only. The developer judged the opportunity
validator correct, and Task 6.1.3 resolved the deadline handling. Task 6.1.2
was completed without a code change or merge.

PostgreSQL uses the English text configuration over message subject and
content with a GIN index. Every search query is scoped to the owner.
A date-filtered search used the composite index on owner and sent time.
At closeout, 136 messages had 136 version-1 classified rows. Event and
opportunity source ownership checks each found zero mismatches.

The repository relevance gate returned nine results for `hackathon` in the
developer's mail. Three results matched the term in the body without
being about hackathons, as expected for full-text body matching. The
developer confirmed Toggle Wars was a hackathon and approved the ranking
without changes.

Search supports category, processing status, sent-date range, and message,
event, or opportunity sources. Invalid filters are rejected before any
database access. Results include classification when available.

Event and opportunity sources exclude flagged possible duplicates by default
and include them with `includeDuplicates=true`. Message-source searches do
not apply the record duplicate filter. The developer verified that an
event-source Caffeine Code search returned one result by default and two
with flagged duplicates included.

`GET /api/v1/search` requires a session. It returns sender details to the
message owner and excludes the full body. Excerpts are plain text, capped at
300 characters and cut at word boundaries where possible. In the developer's
browser check on real mail, `hackathon` returned nine results with the
approved top result. The Caffeine Code search displayed plain-text excerpts
about the event.

## Stage 8 · Assistant

**Complete · 2026-12-07** · 469 tests passed, 0 skipped.

| Completed task | Merge commit |
| --- | --- |
| 8.1 · Deterministic question router | `2889c9c` |
| 8.2 · Owner-scoped retrieval | `2aaa422` |
| 8.3 · Grounded answers and citation checks | `cd82ba7` |
| 8.4 · Assistant route and conversation memory | `62f1518` |
| 8.4.1 · Answer date formatting and framing | `e875bb6` |
| 8.5 · Ask panel on the development page | `e35e633` |

The question router uses deterministic whole-word rules and fixed reason
codes. It strips email addresses and URLs before matching. Unit tests
verified that routing makes no database or model calls.

Retrieval is owner-scoped and uses corrected record values. It excludes
flagged duplicates and caps results at five events, five opportunities,
and five messages. Live checks reported reason codes and counts only.

Grounded answering makes one Gemini answer call when retrieval supplies
items, using those items as its only evidence. Each factual sentence needs
a citation. The server rejects the whole answer if any citation falls
outside the retrieved ID set. The live grounding check accepted an answer
with two items retrieved, one cited, and two sentences.

`POST /api/v1/assistant/answer` requires a session. In-process memory is
keyed by session and holds citation IDs and display fields. It allows
three follow-ups per retrieval, holds up to 500 entries, expires after
30 minutes of inactivity, and clears on restart.

The first prompt produced grounded answers in live checks. Task 8.4.1
added display formatting, a rule against opening framing, and guidance
to keep each sentence to one fact. The stricter prompt produced
`MODEL_DECLINED` on the same data. The developer also observed declines
after loosening the framing rule. A separate automated retry timed out.
Clarifying that the listed items were the current candidate set and
already filtered to the requested scope was followed by an `answered`
result. The final prompt was checked live before commit. Once the data
check passes, treat a decline as a prompt signal and verify prompt
changes with a live request before committing.

The development page’s Ask panel shows the outcome, sentences with
citation IDs, and cited sources as plain text. Dates use the dashboard
display format. The developer’s live check returned `answered` with one
sentence and one source. The cited opportunity matched the Records panel.

## Stage 9 · Automation

**Complete · 2026-12-08** · 485 tests passed, 0 skipped.

| Completed task | Merge commit |
| --- | --- |
| 9.1 · Scheduled pipeline and run log | `d6e3186` |
| 9.2 · Last-run summary and 48-hour reminders | `3c647f3` |

The scheduler runs sync, classification, event and opportunity extraction,
and record building in that order. It isolates failures by step and uses
the existing paced and resumable functions. A single-run lock uses a
90-minute lease. A held lock returns `LOCK_HELD` without creating a run
row. The pipeline releases the lock on success and on failure.
The `pipeline_runs` log stores the trigger, status, timing, per-step
counts, and error codes.

The developer authorized two live runs on their account. The first synced
six messages, classified all six, extracted two opportunities, and created
two opportunity records in about 50 seconds. The second did no new work.
Both succeeded and released the lock. The developer checked both new
opportunities against their emails and confirmed they were correct. At
closeout, all 142 messages were classified at version 1. The first
scheduled run added six of those messages.

The development page shows a read-only last-run panel and a read-only
48-hour upcoming panel. The browser check showed a scheduled run that
succeeded and one upcoming item, the Learner Creator Program opportunity
with its corrected deadline of 8 Dec 2026 at 10:59 pm. Any signed-in user
can see a scheduled run summary because scheduled runs have no user ID.
The pipeline is single-user in practice.

The `com.clarion.pipeline` launch agent is defined in
`deploy/launchd/com.clarion.pipeline.plist` for 06:00 local time, with one
catch-up run when the Mac wakes. The plist passed `plutil` lint, and
`launchctl` showed no matching agent at closeout. The developer handles
installation and removal using the instructions in `DEVELOPMENT.md`.

## Stage 10 · Google Chat integration

**Complete · 2026-12-10** · 518 tests passed, 0 skipped.

| Completed task | Merge commit |
| --- | --- |
| 10.1 · Google Chat connection and space selection | `6f8676f` |
| 10.2 · Read messages from the enabled Chat space | `de46ef9` |
| 10.3 · Scheduled Chat sync without classification | `92376c1` |
| 10.4 · Search stored Chat messages with their space name | `27dbd2a` |

Chat uses a separate connected account and redirect URI on the existing
OAuth client. It requests `chat.spaces.readonly` and
`chat.messages.readonly`. The Gmail connection is unchanged.

Selection matches exact display names and accepts only the `SPACE` type.
The developer requested two school spaces and accepted the result.
**2025 | Section E** matched once and is enabled. **2025 | General**
matched more than once and remains unselected. Direct messages are never
selected or read.

The reader pages through the one enabled space and deduplicates by source
and message ID. It stores each batch in one transaction. The live read
fetched and stored 370 messages. The 06:00 pipeline runs Chat sync after
Gmail sync and before classification. The verified scheduled run fetched
370 Chat messages, stored zero, and left the total at 370.

The developer chose Option A. School Chat content is excluded from
classification until a separate decision. The classifier's selection
query excludes Chat for every caller, and the database contains zero Chat
classifications. Chat messages are excluded from extraction and record
building. Assistant retrieval excludes Chat before ranking and applying
its result limit.

The existing search includes Chat results with their stored space name.
Owner scoping, ranking, and excerpt rules stayed the same. The live
Messages search returned 15 results, including eight Chat results.
The sender field is visible only to the owner, as with Gmail. Unresolved
Chat senders display as `unresolved`, with the sender identifier omitted.

## Pending issues

- The root `package.json` declares Node.js `>=22.12` because Vitest 5 requires it.
- Stage 11 must start Gmail restricted-scope verification before production. Chat app verification remains open.
- The readiness runner's logger argument is optional. The HTTP route passes the API logger.
- Gmail and Chat use Testing-mode refresh tokens that expire about seven days after issue. Gmail was authorized on December 5, 2026, and Chat on December 9, 2026. Reconnect the affected account after signing in on `/dev` when sync reports `GMAIL_UNAUTHORIZED`, `CHAT_UNAUTHORIZED`, or `OAUTH_REFRESH_FAILED`. [Google refresh-token expiration](https://developers.google.com/identity/protocols/oauth2#expiration)
- Developer-run live Google disconnect and reconnect are not yet confirmed. Automated revocation and reconnect checks use mocked Google responses.
- The failed attempts before the diagnostic build have no recorded HTTP status or Gmail error reason. Task 3.3.1 added both diagnostics and verified them with mocked Gmail responses.
- One live initial sync succeeded. Retry behavior under real Gmail rate limits is still unverified.
- ISO-8859-1 and other non-UTF-8 bodies are decoded incorrectly. The charset fixture documents the limitation. A later stage will add charset-aware decoding.
- Search and answering can match visible tracking-looking text in stored content by design. Redaction is deferred and would require a normalizer version bump and reprocessing.
- Attachment metadata is stored for new messages from Task 4.3 onward. Earlier messages have no attachment rows. Backfilling is deferred unless a later stage needs it.
- Gmail and Chat sync store added messages. Deletions and label changes are out of scope.
- The second school space, **2025 | General**, remains unselected because the name matches multiple spaces. Resolve it by renaming one space or by adding selection by ID in a later task.
- Chat content is excluded from Gemini. Enabling classification requires a separate decision after checking the school's policy.
- Chat sync reads all messages in the enabled space on every run. The work grows with the space. Incremental reads by time are deferred.
- Search shows the owner-only sender field for school messages. Revisit this if school policy requires a different rule.
- Direct messages are excluded from all Chat reads.
- Launch agent installation and the first 06:00 run remain open until the developer confirms the run appears in the last-run panel.
- Reminders appear only while the development page is open. Email, push, and other notifications are unavailable.
- The scheduler runs on one Mac. It makes one catch-up run on wake. A run is missed if the Mac stays off past the next run window.
- Scheduled runs have no user ID, so their last-run summaries are visible to any signed-in user. This limits the pipeline to single-user use.
- Pipeline steps are sequential. A long sync delays classification and extraction.
- Letter-spaced source names still require manual correction. The Learner Creator Program name was corrected manually, and automatic normalization is deferred.
- A separate “update of” relationship is deferred. Confirmed updates keep the `possible_duplicate` flag.
- Event start times were checked on sampled and developer-confirmed rows. Verify a wider set before relying on the timestamps for scheduling.
- Gemini free-tier pacing applies per process. Separate processes do not coordinate their pacing.
- Event-source search applies duplicate exclusion by default. Message-source search includes messages regardless of record flags. A future task may align these behaviors if the development page needs it.
- Excerpts prefer word boundaries. Sentence-aware excerpts and full-message access are deferred. The current record source endpoint returns subject, sender, and sent time.
- The relevance gate used the repository directly. The developer also verified search in the browser. Verify a wider set of terms before relying on ranking for scheduling decisions.
- Answers cite the items they rely on. They may cite fewer items than retrieval returned, and completeness is unverified.
- The Ask panel displays full citation IDs. A shortened display is deferred.
- Conversation memory is in-process and clears on restart by design.
- Answering uses Gemini. With `AI_PROVIDER=local`, it returns `AI_NOT_CONFIGURED`. A local answerer is deferred.
- Retrieval is limited to five items of each kind. Questions needing more items cannot see the remainder.
