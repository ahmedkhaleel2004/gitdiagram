# weekly dependency updates

a scheduled t3 job ("GitDiagram weekly dependency update") does this every monday at 6am toronto time, on ahmed-vps. it replaced dependabot. github's security alerts stay on.

## what gets updated
- bun packages in `/`, `workers/presence` and `workers/render`.
- the github actions in `.github/workflows/`: pinned to a full commit sha, with the version as a comment. move both together.

## held back
- `puppeteer-core`: bumped by hand only. it must match the chromium the render container installs (see `docs/dev-setup.md`).
- `typescript` and `eslint` majors: only as their own deliberate change, never in the weekly run.
- `vitest` in `workers/presence`: its major moves only when `@cloudflare/vitest-plugin` supports it.
- any version published less than 3 days ago: wait for next week.

## how
1. work in a fresh worktree off `origin/main`, never in a checkout another agent may be using.
2. minors and patches first, all together. then each other major alone: keep it if the gate passes with at most small fixes, otherwise drop it and name it in the report.
3. run the full gate from `CLAUDE.md`, and `bun run test` in `workers/presence` and `workers/render` when they changed. also look at `bun audit` and the open security alerts (`gh api repos/ahmedkhaleel2004/gitdiagram/dependabot/alerts?state=open`).
4. nothing changed: no commit.
5. ship: one commit, `git pull --rebase`, push to `main`. if `workers/presence` changed, deploy it by hand first (`CLAUDE.md`). watch ci and the cloudflare deploy, then check the live site: `/api/healthz`, the home page and a repo page answer 200.
6. broken live: roll back as `CLAUDE.md` says, revert the commit, and tell ahmed.
