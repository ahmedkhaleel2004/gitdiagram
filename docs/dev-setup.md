# Local development setup

GitDiagram is one Next.js application. The UI and generation API run together; no second backend process is required.

To host your own copy instead, see [Deploy GitDiagram on Render](render.md).

## Prerequisites

- Node.js 22: `22.12` or newer for Next.js and the tooling, and `22.22.2` or newer to run the tests (jsdom 30). CI uses Node 22 (`engines.node`); Node `24.15` or newer also works locally.
- Bun `1.3.14`, the version pinned in `packageManager`, CI and the `Dockerfile`. Do not move to Bun 1.4 yet: it rewrites `bun.lock`.

```bash
node --version
bun --version
```

## Install

```bash
bun install
cp .env.example .env
```

Use `bun ci` when you want an exact frozen-lockfile install, such as in CI.

`bun install` also turns on the versioned git hooks in `.githooks/` (the `prepare` script sets `core.hooksPath`). The pre-push hook runs the fast CI checks (formatting, lint, typecheck and knip) in a few seconds, because a push to `main` deploys to production even when CI fails. Skip it once with `git push --no-verify`.

## Configure

`.env.example` lists every setting with its default and is the source of truth; this section covers the groups.

Set these storage and coordination variables in `.env`:

- `R2_ACCOUNT_ID`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `R2_PUBLIC_BUCKET`
- `R2_PRIVATE_BUCKET`
- `CACHE_KEY_SECRET`
- `UPSTASH_REDIS_REST_URL`
- `UPSTASH_REDIS_REST_TOKEN`

The two `UPSTASH_*` settings name the HTTP protocol. Production uses
[GitDiagram’s state Worker](../workers/state/README.md). For local development
use a separate Redis REST endpoint such as Upstash or serverless-redis-http.
Never point tests at production.

Choose one AI provider:

- OpenAI: `AI_PROVIDER=openai` and `OPENAI_API_KEY`
- OpenRouter: `AI_PROVIDER=openrouter` and `OPENROUTER_API_KEY`
- Meta: `AI_PROVIDER=meta` and `META_API_KEY` (Muse Ember unless `META_MODEL` names another)

Optional generation controls include:

- `OPENAI_MODEL`
- `SARVAM_API_KEY` (DeepSeek V4.1 Flash on Sarvam draws diagrams once OpenAI's free daily tokens are used, GPT-6 Luna when it fails or is slow; needs `AI_PROVIDER=openai`)
- `BEDROCK_API_KEY` (Amazon Bedrock draws the diagram when the credit on `OPENAI_API_KEY` is used up, only with `BEDROCK_BACKUP_ENABLED=true`)
- `OPENAI_COMPLIMENTARY_GATE_ENABLED`
- `OPENAI_COMPLIMENTARY_DAILY_LIMIT_TOKENS`
- `OPENAI_COMPLIMENTARY_MODEL_FAMILY`
- `OPENROUTER_MODEL`
- `OPENROUTER_SITE_URL`
- `OPENROUTER_APP_NAME`
- `GENERATION_RATE_LIMIT_MAX` / `GENERATION_RATE_LIMIT_WINDOW_SECONDS` (per-IP limit on server-funded runs, default 8 an hour)
- `GENERATION_INFRASTRUCTURE_RATE_LIMIT_MAX` / `GENERATION_INFRASTRUCTURE_RATE_LIMIT_WINDOW_SECONDS` (per-IP limit on every caller, default 60 an hour)
- `MCP_RATE_LIMIT_MAX` / `MCP_RATE_LIMIT_WINDOW_SECONDS` (per-network limit on tool calls to the MCP server at `/mcp`, default 120 an hour; per person, with 20 times that per network, when a chat app such as ChatGPT names the person)
- `MCP_APP_ORIGIN` (where the MCP App diagram view's script loads from, default `https://gitdiagram.com`; point it at a tunnel to try the view in ChatGPT's developer mode)
- `OPENAI_APPS_CHALLENGE` (the domain-verification token from OpenAI's plugin portal, served at `/.well-known/openai-apps-challenge`; or `SET` it in Redis at `openai:v1:apps-challenge`, which needs no redeploy)

Optional GitHub authentication:

- `GITHUB_PAT` for one token
- `GITHUB_PATS` for a comma- or newline-separated token pool
- `GITHUB_APP_ID` or `GITHUB_CLIENT_ID`, plus `GITHUB_PRIVATE_KEY` and `GITHUB_INSTALLATION_ID`, for GitHub App authentication

The App installation and every token share the server's reads in turn, each with its own hourly limit (tokens from one GitHub account share that account's limit). A credential GitHub has throttled is skipped until its reset time, and a diagram whose read hit the limit is retried once on another credential.

- `GITHUB_CONNECT_CLIENT_ID`, `GITHUB_CONNECT_CLIENT_SECRET`, `GITHUB_CONNECT_APP_SLUG` and `NEXT_PUBLIC_GITHUB_CONNECT=1` for "Continue with GitHub" on private repositories (a separate GitHub App; see `.env.example`)

Optional browser analytics:

- `NEXT_PUBLIC_POSTHOG_KEY`

Optional explainer videos, operator dashboard and live presence:

- `VIDEO_EXPLAINER_ENABLED=1` and `NEXT_PUBLIC_VIDEO_EXPLAINER=1` turn videos on. They need `OPENAI_API_KEY` (GPT-6.2 Sol, and whisper-1, which times the words outside a video container) and `VIDEO_VERTEX_CREDENTIALS` (a single-line service account JSON for Vertex AI with `aiplatform.endpoints.predict`), plus `ANTHROPIC_API_KEY` while a configured video model is a Claude model (the default).
- `VIDEO_ADMIN_TOKEN` (32+ characters) signs the dashboard (`workers/admin`) in to the admin API and skips the video limits. `ANTHROPIC_ADMIN_KEY` lets the dashboard show the Claude credit left. To run the dashboard against a local site: `cd workers/admin && SITE_ORIGIN=http://localhost:3000 PORT=8798 DEV=1 bun src/server.ts`.
- `NEXT_PUBLIC_PRESENCE_URL` and `PRESENCE_SECRET` connect the site to the presence worker (see [workers/presence/README.md](../workers/presence/README.md)).
- Local MP4 renders need `VIDEO_RENDER_CHROME_PATH` and must run `next dev` under Node, not Bun.
- The `VIDEO_*` limits, `SPONSOR_*` settings and `CRON_SECRET` are documented in `.env.example`.

The default OpenAI configuration is:

```dotenv
AI_PROVIDER=openai
OPENAI_MODEL=gpt-6-luna
```

An OpenRouter example:

```dotenv
AI_PROVIDER=openrouter
OPENROUTER_API_KEY=...
OPENROUTER_MODEL=openai/gpt-5.6-terra
OPENROUTER_SITE_URL=http://localhost:3000
OPENROUTER_APP_NAME=GitDiagram
```

## Run

```bash
bun run dev
```

The application is available at [http://localhost:3000](http://localhost:3000). Next.js Route Handlers under `/api/generate/*` run in the same process.

For a production-mode local check:

```bash
bun run build
bun run start
```

## Verify

```bash
bun run gate
```

The gate runs every check CI runs, side by side, in about 30 s: lint (fails on any warning), formatting, knip (unused files, exports and dependencies), the dependency audit (`scripts/audit.sh`), the tests, the build, and typecheck and tests for `workers/presence`, `render`, `admin`, `state` and `browse-search` (typecheck only). After the build it runs the TypeScript 7 type check (with the route types the build writes), `check:video-tracing` (video routes trace ffmpeg, never the Chromium launcher where it is not needed, within size ceilings) and `perf:budget` (route, chunk and video engine size budgets). `bun run gate test lint` runs only the checks named. Each is also its own script (`bun run lint`, `bun run test` and so on).

CI runs the same checks as parallel jobs (`.github/workflows/ci.yml`), plus a build of the `Dockerfile`.

The test suite includes real Mermaid parser contract tests for the deterministic graph compiler, API route tests, cancellation and quota tests, storage concurrency tests, and browser-rendering safety tests.

## Troubleshooting

- **Typecheck or build fails on files under `.next/dev/types`.** `tsconfig.json` includes the route type validators that `next dev` generates there, and a stale copy from an older checkout can break `bun run typecheck` and `bun run build`. Delete it with `rm -rf .next/dev`; the next `bun run dev` regenerates it.
- **MP4 renders.** Renders launch the Chromium named by `VIDEO_RENDER_CHROME_PATH` (Debian's, in the render container). `puppeteer-core` is pinned and bumped by hand so it keeps matching that Chromium (see `lib/puppeteer/revisions.js` in puppeteer-core). The Bun dev server cannot load the render externals: run `next dev` under Node to test renders locally.

## Deploy

Production is Cloudflare Workers, built with OpenNext. A push to `main` deploys it (`.github/workflows/cloudflare.yml`). "hosting on cloudflare" in [the agent guide](operations/agent-guide.md) covers deploying by hand, rolling back, secrets and staging.

The same source can be redeployed to Railway later through `Dockerfile` and `railway.json`. Those files are an offline recovery recipe, not a live standby. The container uses Next.js standalone output, listens on Railway's injected `PORT`, runs as a non-root user, and checks `/api/healthz` before promotion. `NEXT_PUBLIC_*` values are compiled in at build time, so they must be passed as build arguments (the `Dockerfile` declares them); MP4 renders there call the server on `http://127.0.0.1:$PORT` unless `VIDEO_INTERNAL_ORIGIN` is set. See [deployment-failover.md](deployment-failover.md) for the recovery procedure, including why the video gate and per-network limits must not be trusted on a host that does not write the request headers the Worker does.
