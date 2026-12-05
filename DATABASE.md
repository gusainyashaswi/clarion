# Database

## Overview

Clarion runs PostgreSQL 19 through Docker Compose for local development.
Prisma 7 manages the schema and migration history in `packages/database/prisma`.
Create a migration without applying it, review its SQL, then apply it to the local database.

```sh
pnpm --filter @clarion/database exec prisma migrate dev --config prisma.config.ts --name your_migration_name --create-only
pnpm --filter @clarion/database exec prisma migrate dev --config prisma.config.ts
pnpm --filter @clarion/database exec prisma migrate status --config prisma.config.ts
pnpm db:generate
```

## Tables

| Table | Purpose |
| --- | --- |
| `users` | User accounts with email, optional password hash, and optional display name |
| `user_profiles` | Optional one-to-one user profile with a timezone |
| `sessions` | Session token hashes, expiration times, and optional revocation times |
| `sources` | Provider accounts connected by a user |
| `source_spaces` | Provider spaces within a source |
| `messages` | Normalized plain-text messages scoped to a user and source |
| `message_attachments` | Attachment metadata associated with a message |
| `connected_accounts` | A user's Google connection, linked source, granted scopes, and connection status |
| `oauth_credentials` | The encrypted refresh token and encryption key version for a connected account |

## Relationships

| Foreign key | References | On delete |
| --- | --- | --- |
| `user_profiles.user_id` | `users.id` | Cascade |
| `sessions.user_id` | `users.id` | Cascade |
| `sources.user_id` | `users.id` | Cascade |
| `source_spaces.source_id` | `sources.id` | Cascade |
| `messages.user_id` | `users.id` | Cascade |
| `messages.source_id` | `sources.id` | Cascade |
| `messages.source_space_id` | `source_spaces.id` | Set null |
| `message_attachments.message_id` | `messages.id` | Cascade |
| `connected_accounts.user_id` | `users.id` | Cascade |
| `connected_accounts.source_id` | `sources.id` | Cascade |
| `oauth_credentials.connected_account_id` | `connected_accounts.id` | Cascade |

## Constraints

| Unique index | What it protects |
| --- | --- |
| `users_pkey` | One row per user ID |
| `user_profiles_pkey` | At most one profile per user |
| `sessions_pkey` | One row per session ID |
| `sources_pkey` | One row per source ID |
| `source_spaces_pkey` | One row per space ID |
| `messages_pkey` | One row per message ID |
| `message_attachments_pkey` | One row per attachment ID |
| `users_email_key` | One user per stored email address |
| `sessions_token_hash_key` | One session per token hash |
| `sources_user_id_provider_external_account_id_key` | One connection per user, provider, and external account |
| `source_spaces_source_id_external_space_id_key` | One row per external space within a source |
| `messages_source_id_external_id_key` | One row per external message within a source |
| `connected_accounts_pkey` | One row per connected account ID |
| `connected_accounts_source_id_key` | At most one connected account per linked source |
| `connected_accounts_user_id_provider_external_account_id_key` | One connection per user, provider, and external account |
| `oauth_credentials_pkey` | One row per credential ID |
| `oauth_credentials_connected_account_id_key` | At most one credential row per connected account |

`messages.recipients` is `NOT NULL` and defaults to an empty text array.

## Ownership rule

Every user-owned row links to a user directly or through its parent.
Message queries must be scoped to a user. The database validates
`messages.user_id` and `messages.source_id` independently, so a message can
currently reference a source owned by a different user. Application writes must
verify that the two owners match. Stage 3 will enforce this rule in the service
layer and test it.

## Deferred tables

| Tables | Planned stage |
| --- | --- |
| `sync_jobs`, `sync_checkpoints` | Stage 3 |
| `categories`, `message_categories` | Stage 4 or 5, whichever first needs them |
| `ai_processing_logs`, `ai_extractions` | Stage 5 |
| `organizations`, `opportunities`, `events`, `tasks`, `announcements`, and their relationship tables | Stage 6 |
| `user_preferences`, `user_interactions` | Stage 2 or 8, whichever first needs them |
| `reminders`, `notification_logs` | Stage 9 |

## Migration history

1. `20261205183827_init_users_sessions`
2. `20261205195940_init_sources`
3. `20261205200353_init_messages`
4. `20261205200705_require_message_recipients`
5. `20261205204548_init_connected_accounts`

## Local reset

```sh
pnpm db:down
pnpm db:up
```

These commands recreate the container. The named `postgres_data` volume
retains the data and applied migration history.
