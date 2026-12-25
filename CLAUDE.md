# gitdiagram

gitdiagram.com turns a github repo into an interactive mermaid architecture diagram, plus narrated explainer videos, a public mcp server and sponsor ad slots. one next.js 16 app router app (react 19, typescript, tailwind 4, bun). the api is route handlers under `src/app/api/`. public repo `ahmedkhaleel2004/gitdiagram`, branch `main`. it is live with paying sponsors.

production is cloudflare workers (opennext). vercel no longer builds or serves it. how the code works: `docs/architecture.md`. background and dates: `docs/HISTORY.md`.

## hard rules

- **a push to `main` is a production deploy**, even when ci fails. run the gate first. pushes that touch only root `*.md`, `docs/**` or `experiments/**` don't deploy.
- commit to `main`, no branches or PRs unless i ask. `git pull --rebase` first: the sponsor readme workflow commits to `main` by itself.
- secrets never go in the repo, ci, logs or chat. they live in the workers and in `~/.config/gitdiagram/` on `ahmed-vps`.
- no real stripe charges while testing (staging has a test key). keep paid model, voice and video calls small. cloudflare has no hard spending cap, and i want no spend alerts on it.
- never delete production R2 objects, state records, redis keys or workers without my say-so. `bun run diagram:delete owner/repo` is for an owner's request only (dry run without `--apply`).
- **sponsor campaigns** (`src/lib/sponsor-campaign.ts`, `sponsor-creative.ts`) are paid bookings with fixed dates. change them only when i say. `docs/operations/sponsor-clicks.md` records each booking.
- **numbers on `/advertise`** are honest and real: every real person on every page counts, guides and examples included. no bots, test traffic, double counting or wrong labels.
- **the live switches in the dashboard** change what visitors get. flip them only when asked, and read them live (`HGETALL admin:v1:controls`), never from a note.
- private repos: public reads use only the public R2 namespace. a visitor's github token travels per request and is never stored. private diagrams from a sign-in are stored under a key made with `CACHE_KEY_SECRET` (`githubConnectionStorageKey`), never a readable `github-user:<id>`.
- what a video cost never reaches the browser (`publicVideoArtifact` strips it).
- diagram safety is three layers (server validation, the deterministic compiler, client sanitizing). a change to one leaves the others intact.
- server code stays under `src/server/` behind `server-only`.
- no stand-in data and no silent fallbacks. when something fails, show a plain error and log the reason.
- the vercel project and the old preview projects stay where they are. don't delete them without my say-so.

## commands

```bash
bun run dev            # localhost:3000
bun run test           # vitest (server project: node, client project: jsdom, or node when the file says so)
bun run check          # lint + typecheck
bun run typecheck      # about 1 s. never `bunx tsc`: that is the old compiler, over 10 times slower
bun run build
bun run gate           # everything ci checks, side by side, about 30 s
bun run shots <origin> <out-dir> --paths /,/browse --themes light,dark   # screenshots, about 1 s each
```

the gate is `bun run gate`: lint, format, knip, audit, tests, build, all five workers, then typecheck, video tracing and perf budgets. it prints one line per check and the full log of any that failed. run it in the foreground; `bun run gate test lint` runs only those.

environment: copy `.env.example` to `.env` (`docs/dev-setup.md`). path alias `~` is `src/`. `experiments/` is left out of typecheck and lint.

## before changing a subsystem

read the relevant section of `docs/operations/agent-guide.md` first. for deploys, read the cloudflare and rollback sections. changes to workers, cached pages, server routes, layouts, videos, admin or mcp require their checks there.

never enable paid meta or the bedrock backup without my yes. never weaken private diagram isolation or leak video costs. keep refunds covered by tests. remember the engine version and poster steps before shipping video changes. never change the visibility prompts. the public mcp stays read only.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
