# Development

## Prerequisites

- Node.js 22.12 or later
- pnpm
- Git
- Docker with Docker Compose for the local database

## Setup

```sh
git clone https://github.com/gusainyashaswi/clarion.git
cd clarion
pnpm install
cp .env.example .env
pnpm db:up
pnpm --filter @clarion/database db:migrate
pnpm db:generate
```

Git ignores `.env`. The applications read `process.env`. Pass the file to Node
with `--env-file` when you want its values loaded.

## Build, check, and run

```sh
pnpm build
pnpm typecheck
pnpm test
```

After building, run the API and worker in separate terminals from the repo root.

```sh
node --env-file=.env apps/api/dist/server.js
node --env-file=.env apps/worker/dist/worker.js
```

With PostgreSQL healthy and migrations applied, run `pnpm test` from the repo
root. Vitest loads the root `.env` for the API and database suites and uses
fixture Google settings. Tests that require the database report a skip if
`DATABASE_URL` is unset.

Use `pnpm db:down` to stop PostgreSQL. Compose publishes it on localhost port
5432 by default. If that port is busy, set `POSTGRES_HOST_PORT` in `.env` and
use the same port in `DATABASE_URL`.

## Environment variables

| Variable | Allowed values | Default |
| --- | --- | --- |
| `NODE_ENV` | `development`, `test`, `production` | `development` |
| `PORT` | Integer from 1 to 65535, coerced from a string | `3000` |
| `DATABASE_URL` | Non-empty PostgreSQL connection string | Required |
| `GOOGLE_CLIENT_ID` | Non-empty OAuth web client ID from Google Cloud | Required |
| `GOOGLE_CLIENT_SECRET` | Non-empty secret from the same OAuth web client | Required |
| `GOOGLE_REDIRECT_URI` | Valid URL that exactly matches an authorized redirect URI for the client | Required |
| `TOKEN_ENCRYPTION_KEY` | Base64 encoding of exactly 32 random bytes | Required |
| `LOG_LEVEL` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` | Optional. The logger uses `info` in production and `debug` otherwise when unset. |

## Google OAuth setup

1. Create or select a Google Cloud project and enable the Gmail API.
2. Configure the OAuth consent screen for an external audience in **Testing**
   status and add the Google account you will use as a test user.
3. Create a **Web application** OAuth client. Register
   `http://localhost:3000/api/v1/accounts/google/callback` as an authorized
   redirect URI and set `GOOGLE_REDIRECT_URI` to that exact URL in `.env`.
4. Set the client ID and secret in `.env`. Clarion requests basic account
   identity and the read-only Gmail scope `https://www.googleapis.com/auth/gmail.readonly`.

[Google OAuth web server setup](https://developers.google.com/identity/protocols/oauth2/web-server) ·
[Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)

Generate a local encryption key and save the output as `TOKEN_ENCRYPTION_KEY`
in the ignored `.env` file.

```sh
openssl rand -base64 32
```

Google refresh tokens for external apps in **Testing** status expire after
about seven days when Gmail access is requested. Reconnect the Google account
to obtain a new refresh token. [Google refresh-token expiration](https://developers.google.com/identity/protocols/oauth2#expiration)

## Development test page

Start the compiled API with the local environment loaded.

```sh
NODE_ENV=development node --env-file=.env apps/api/dist/server.js
```

Open `http://localhost:3000/dev` to register, log in, manage the session, and
connect, list, or disconnect Google accounts. The page is available in
development. Production and test return the normal JSON 404.

If port 3000 is occupied, use a free port such as 3100 for smoke or manual
checks. The automated API tests use ephemeral ports. For a manual Google flow
on a different port, register the matching OAuth callback URL in Google Cloud
and update `GOOGLE_REDIRECT_URI` in `.env`.

## Git workflow

Create one branch per task from updated `main`, named `task/<number>-<name>`.
Verify the task, commit on its branch, and push it to origin. At the start of
the next task, merge the finished branch into `main`, verify the result, and
push `main`. Make task commits on task branches.

## Scheduled pipeline on macOS

The launch agent runs at 06:00 Mac local time. If the Mac sleeps through the
scheduled time, launchd coalesces missed calendar triggers into a single run on
wake. The pipeline syncs active accounts, classifies messages, extracts events and
opportunities, then builds both types of record. PostgreSQL must be running and
the local `.env` must configure the providers. The run log is in `pipeline_runs`,
and process output goes to the ignored `logs/pipeline.log`.

The first unattended scheduled run succeeded on 10 December 2026 at 03:30 local
time. It fetched four messages and created one event record. The schedule
returns to 06:00 local time for future runs.

From the repository root, prepare and install the agent with the following commands.
Review the absolute Node and checkout paths in the plist if your setup differs.

```sh
pnpm build
mkdir -p logs "$HOME/Library/LaunchAgents"
cp deploy/launchd/com.clarion.pipeline.plist "$HOME/Library/LaunchAgents/"
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.clarion.pipeline.plist"
```

To uninstall the agent:

```sh
launchctl bootout "gui/$(id -u)/com.clarion.pipeline"
rm "$HOME/Library/LaunchAgents/com.clarion.pipeline.plist"
```

With the database running, use `pnpm --filter @clarion/api pipeline:run` for a
one-off run. The command uses the same scheduled pipeline and lock.
