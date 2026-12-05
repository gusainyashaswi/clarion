# Development

## Prerequisites

- Node.js 22.12 or later
- pnpm
- Git

## Setup

```sh
git clone https://github.com/gusainyashaswi/clarion.git
cd clarion
pnpm install
cp .env.example .env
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

## Environment variables

| Variable | Allowed values | Default |
| --- | --- | --- |
| `NODE_ENV` | `development`, `test`, `production` | `development` |
| `PORT` | Integer from 1 to 65535, coerced from a string | `3000` |
| `LOG_LEVEL` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` | Optional. The logger uses `info` in production and `debug` otherwise when unset. |

## Git workflow

Create one branch per task from updated `main`, named `task/<number>-<name>`.
Verify the task, commit on its branch, and push it to origin. At the start of
the next task, merge the finished branch into `main`, verify the result, and
push `main`. Make task commits on task branches.
