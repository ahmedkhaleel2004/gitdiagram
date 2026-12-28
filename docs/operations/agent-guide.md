## hosting on cloudflare

account `8a4f309f2639721dc9f4f0d1790fd6d5`. four workers from one build:

- `gitdiagram-edge` (`wrangler.edge.jsonc`): the routes and static files. answers cached pages at each location.
- `gitdiagram` (`wrangler.jsonc`): the site's worker: firewall, routing, page cache, render containers, crons.
- `gitdiagram-server` (`wrangler.server.jsonc`): the next.js server, placed near the state worker in Virginia.
- `gitdiagram-server-local` (`wrangler.server-local.jsonc`): the same server where the visitor is, for long or memory-heavy work.

**an isolate over 128 MB is killed with everything it is running.** a new route that loads the whole browse index, runs long or holds tens of MB goes in `runsWhereTheVisitorIs` (`src/lib/cloudflare-edge.ts`).

### check the live state

```bash
curl -sI https://gitdiagram.com | grep -iE 'server|server-timing|x-opennext'
for c in wrangler.edge.jsonc wrangler.jsonc wrangler.server.jsonc wrangler.server-local.jsonc; do bunx wrangler deployments list -c $c | tail -8; done
gh run list -L 10
bun run cf:usage --site                       # spend so far and a projected month
bunx wrangler tail gitdiagram                 # live logs (gitdiagram-errors: one line per failed invocation)
node scripts/video-pipeline-test.mjs health   # video runs made, failed, lost
curl -s https://gitdiagram.com/api/healthz    # redis false = every free generation fails
```

on this server wrangler needs `CLOUDFLARE_API_TOKEN=$(cat ~/.config/gitdiagram/cloudflare-api-token)` and `CLOUDFLARE_ACCOUNT_ID`.

### deploy and roll back

- deploy: push to `main`. by hand: `bun run cf:deploy` (`--skip-build`, `--secrets`). it refuses to start while any config binds a placeholder KV id: `node scripts/cf-page-cache-kv.mjs set <id>` sets the page cache namespace in all four. the site's worker warms each new build itself for its first 12 minutes (cron).
- a new durable object class the server binds must ship in `gitdiagram` one deploy earlier.
- a deploy takes up to about 25 seconds to reach every machine, so the deploy first writes the build's `_next/static` files to the page cache's KV namespace for a week, where an edge worker without a file looks before it asks the site's worker (`src/lib/static-files.ts`). `edge.static_file_missing` in its logs is a file found nowhere, or KV failing.
- every deploy empties the page cache and cuts open streams. many deploys in a day cost R2 writes and slow first views.
- `workers/state` owns live counters, locks, payments, controls and sign-in and video indexes. the four site workers call its one SQLite durable object directly. the dashboard, containers and scripts use its authenticated HTTP endpoint under the old `UPSTASH_REDIS_REST_*` names. ship it by hand before a site change that needs it. see `workers/state/README.md`.
- `workers/browse-search` keeps the browse index loaded and answers searches for both servers, which bind its class. its first deploy is by hand, before the site's: `bunx wrangler deploy -c workers/browse-search/wrangler.jsonc`. without it `cf:deploy` stops before it builds anything and names it. after that every site deploy ships it too. searches work without it, only slower, so it can be rolled back alone; to stop using it, roll back the two servers. never delete it while a server binds it.
- `workers/presence` and `workers/errors` deploy by hand (`bunx wrangler deploy` in the folder), before a site deploy that needs them. bump `PRESENCE_PROTOCOL` with any protocol change, worker first.
- roll back all four, servers first: `bunx wrangler rollback -c wrangler.server.jsonc`, `-c wrangler.server-local.jsonc`, plain, then `-c wrangler.edge.jsonc`.
- vercel is not a rollback any more.

### secrets

the full set is `~/.config/gitdiagram/cloudflare/production.env.json` on `ahmed-vps`. to add one: `bunx wrangler secret put NAME` on the site's worker and both servers, or add it to the json and run `bun run cf:deploy --secrets`. a secret put on a server worker isn't served until a full deploy.

### workers are not node (each of these cost real visitors something)

- no filesystem, no child processes. `after()` work has about 30 s.
- a request must not await a promise another request started: module-level promises go through `sharedRead` / `outliveRequest` (`src/server/shared-read.ts`).
- `fetch(..., { redirect: "error" })` throws. use `"manual"` and treat a 3xx as a failure.
- node-only http clients can hang: stripe and R2 use fetch clients.
- model apis see the visitor's country from a worker and openai refuses some. model clients take `...modelFetchOption()` (`src/server/model-fetch.ts`), which resends through the `US_RELAY` durable object.
- an uncached `fetch` while a page renders for the cache fails the page with a 500. keep such calls out of anything a layout or cached page reads.
- every new isolate parses the server's whole script before it answers (about 1 request in 20 meets one). libraries only a browser or a render container runs go in `browserOnly` / `NOT_ON_WORKERS` (`next.config.js`), which stubs them in the workers build. `patches/@opennextjs%2Fcloudflare@*.patch` stops the script being parsed twice: make it again when OpenNext is upgraded. `scripts/cf-check-server.mjs` fails the build if either comes undone.
- the next.js proxy is not in the cloudflare build. change the rules in `src/lib/proxy-rules.ts`, not `proxy.ts`.
- keep workers-only behaviour behind `cloudflareContext()`: the same code runs in the render containers and locally.
- give a new public `GET` route a shared cache lifetime only if its answer is the same for everyone.
- pictures drawn with next/og (`src/server/og/`) use no box-shadows or filters: Satori turns each into a full-picture mask and blur, and README pictures went past the 30 s CPU limit (a test enforces it). clips cost the same way: `overflow: hidden` masks every element inside it, about 85% of the share card's CPU, so the card draws whole and covers what runs past its edges. the README picture is stored once per diagram (`stored-picture.ts`).

### credits

$10,000 of cloudflare startup credits, to 2027-10-07 (balance: `GET /accounts/<id>/billing/credits`). the site samples 5% of requests. check the $0 enterprise zone plan before the credits end. production warms popular pages every minute until 2027-09-01 (`WARM_UNTIL`). video machines sleep after 30 idle seconds. keep `RENDER_KEEP_AWAKE` off. the shared page cache stores a page and its navigation data together, once per version.

### staging

`node scripts/cf-staging.mjs deploy` puts the whole site on `gitdiagram-staging` with its own bucket, redis and a test stripe key. `destroy` removes it. a branch preview with live data: `bun run cf:preview deploy` puts this checkout on its own five `gitdiagram-preview*` workers at gd.ahmedkhaleel.com (behind my login), reading live diagrams and never changing them (no crons but the warm-up, no containers, test stripe key). `scripts/video-model-replay.mjs` replays a recorded generation, so load tests cost nothing.

## diagram pipeline (`src/server/generate/`, details in `docs/architecture.md`)

- the whole repository comes in one download from github's archive host (`repository-archive.ts`, about 0.3 s), one too large to arrive in time as the files most worth reading in one git request (`repository-pack.ts`), becomes a numbered map of who uses whom (`repository-map.ts`), and the model answers in the map's numbers (`architecture-output.ts`). code then checks every arrow (`edge-choice.ts`) and opens a folder's box on the file that leads it (`folder-lead.ts`). a repository under eight code files has its pages, notebooks, scripts or documents read too (`readingRules`) and keeps its own older prompt, map and arrow rules (`isSmall`): the newer ones drew those worse. a diagram is about 1,800 tokens in and 460 out, and luna draws without thinking: any change to the prompt, the map or the format goes through `experiments/diagram-truer` first. length limits inside the schema's patterns make Sarvam write at less than half speed.
- the model returns a strict graph, `graph.ts` validates every path against the real tree, and `compileDiagramGraph` turns it into mermaid.
- mermaid is patched (`patches/mermaid@*.patch`): its drawing code reads one kept copy of the configuration instead of copying all of it hundreds of times a diagram. nothing on the flowchart path may write to that copy (`mermaid-patch.test.ts` freezes it). after a mermaid upgrade the build stops until the patch is made again for the new version; the error says how. layouts and the layout version stay the same.
- `mermaid-validator.ts` is test-only: never import it into production code.
- the client renders with `securityLevel: "antiscript"`. `strict` breaks the click links the diagram needs.
- public diagrams are laid out ahead of time on a render container and stored next to the diagram (`src/server/diagram-layout/`, `docs/architecture.md` step 8); the page draws that without Mermaid or ELK. a miss is logged, the browser lays out as before and the miss asks for one. the layout version hashes the files in `scripts/diagram-layout-version.mjs`: a change there lays out everything afresh, so after such a deploy run `bun run layouts:backfill` (dry run without `--apply`), then `bun run home:layouts` so the home page's four examples match their repository pages. layouts are measured in the shipped Archivo copy, never the device's fonts. the stored layout also carries its text widths, measured in copies of the site's own fonts (`public/diagram-layout/site-fonts/`), and the repository page draws the diagram into its HTML from them (`diagram-poster.tsx`), so it shows at first paint. the gate's `fonts` check fails when next/font's files change: copy the new ones in (a new layout version, so backfill after that deploy). the carvings each page weighs are stored in the same record for one carving version (`scripts/diagram-carving-version.mjs`): after a change to the carving code each page works its own out once more and saves them, so there is nothing to run. a file `first-drawing.ts` newly imports goes in that list (a test enforces it).
- the abuse limiters fail open on state errors because the daily quota still bounds spend. mutating routes require same-origin requests.
- a public diagram goes to gpt-6-luna while openai's free daily tokens last (to 9.5M of 10M), then to DeepSeek V4.1 Flash on Sarvam (`sarvam.ts`, `SARVAM_API_KEY`, a ₹100,000 credit). a private repo never goes to luna first: openai may train on what the free tokens pay for. if one model can't, the other draws it. every luna call on our key counts toward the same daily number (`holdTokens` in the stream route): keep it that way. the early read of that number (`readSettledFreeTokens`) may only skip a hold that would be refused, never count or admit anything. the dashboard's "Draw on Sarvam" switch turns sarvam off in a second, and then luna draws everything. a visitor's own key always goes to openai.
- `AI_PROVIDER` stays openai (gpt-6-luna). meta's free ember window is over. never use paid Meta without my yes.
- when openai's credit is gone, the diagrams luna has to draw stop with a plain error. a backup on amazon bedrock (Qwen3 Coder, `bedrock.ts`) is built and off: it would spend the aws credits my servers run on, about $45 a day. never set `BEDROCK_BACKUP_ENABLED=true` in production without my yes. a zero openai balance also stops the free daily tokens, so before it empties a timer on `ahmed-vps` (`gitdiagram-openai-balance`) turns on the dashboard's "Free diagrams only" switch: about 4,000 luna diagrams a day for $0. sarvam's don't count. after a grant or top-up, save the new balance (`bun ~/.local/share/gitdiagram-openai-balance/watch.mjs --balance <usd>`) and turn the switch off.
- ELK's worker is watched (`src/features/diagram/elk-guarded.ts`): one that fails, stalls or dies is replaced once, then the page says so, and its Try again draws the diagram already there without a new run. `elk-in-worker.ts` still holds the old, unwatched worker, because its hash is part of the layout version: remove `startElkWorker` and the default export with the next new version.

- the longer explanations on well-known repo pages (`src/server/walkthrough/`, architecture.md step 10) are written only by `bun run walkthroughs:backfill`, never by a diagram run and never for a private repo. it is a dry run without `--apply`, goes most stars first or down a `--list` made by `bun run walkthroughs:rank` (google and ai visits, then stars), resumes from its log (`~/.local/state/gitdiagram/walkthroughs.jsonl`) and stops at `--cap-usd`, which counts earlier runs. it spends the sarvam credit that also draws diagrams. a change to its prompts, checks or reading goes through `experiments/repo-walkthrough` first and bumps `WALKTHROUGH_VERSION`: the next back-fill then writes the old ones again. `bun run diagrams:redraw-old` draws again, one at a time through the live route, the diagrams from before march 2026 that have no components or connections.

## explainer videos (`src/{server,features,components}/explainer/`)

- sonnet 5.6 writes and designs standard videos. opus 5.6 handles paid videos, repos with 10,000+ stars, operator runs and any personal upgrades (off by default). `planner.ts` fixes both models. see `.env.example` for the star threshold and effort settings. no openai model stands behind a film: when the claude credit runs out, new videos pause and that visitor or buyer is refunded. never set `VIDEO_FALLBACK_MODEL` to an openai model without my yes.
- video feedback goes to VIDEO_FEEDBACK_TO through Cloudflare Email Sending on both server workers. only feedback@mail.gitdiagram.com can send. staging and previews have no email binding.
- one narrator through Vertex AI (Gemini 3.8 Flash TTS, Charon). VIDEO_VOICE_BUDGET_USD caps narration alone, VIDEO_VOICE_END_UTC stops it before the grant ends. check the shared credit in Google Cloud Billing before other use. one take, no fallback voice and no delivery tags. the director's `say` tells it how names are pronounced, in the style only, never in the script text. whisper on workers ai gives the word timings, for $0 inside its free daily allowance (`workers-ai-words.ts` stops before it runs out), and the pauses in the audio correct them. never prompt it with the script (it hallucinated). openai's whisper-1 is only the stand-in and dies on 2027-02-26: no other openai model gives word times.
- who may start one is set live in the dashboard. the limits are per person (a browser cookie), never per IP as the main limit, and a limit message never says "network". only the operator may regenerate a video; `VIDEO_TEST_ORIGIN=https://gitdiagram.com node scripts/video-pipeline-test.mjs generate owner/repo --opus` does it with opus 5.6 at high effort in every role (paid, one video at a time).
- paid videos: every failure refunds. don't change refund or claim logic without tests.
- **with any change under `public/video-engine`, bump `ENGINE_VERSION` and every `?v=` in `stage.html` and `engine.css` together** (a test enforces it).
- MP4s, posters and stills are named by the engine that drew them (`poster.e25.jpg`). with a new engine, run `bun run video:posters --origin <a server on it> --apply` before the push (any server of this checkout, even a local one: the live engine ignores newer files), so every page switches at deploy; it is additive and never overwrites, so get the stills right first. until a still exists, pages get the older engine's, cached only minutes. any server writing production storage with another engine (a branch preview) runs with `VIDEO_PRUNE=off`.
- a watch page keeps for six hours. a video's files changed from outside the site (`video:posters` run after a deploy, files removed by hand) don't refresh it: POST `{ "video": { "username", "repo" } }` to `/api/internal/revalidate` with `CRON_SECRET` for each one.
- in the live frame keep `gsap.config({ force3D: false })`, and no `will-change`, 3d transforms or live svg filters on full-frame elements: webkit gives every such layer a full-size buffer and iphone safari crashes.
- a new video's landscape MP4 is made right after its poster, before anyone presses Download (`render-ahead.ts`). it starts only when no other MP4 is being made, one at a time, at most `VIDEO_RENDER_AHEAD_DAILY_LIMIT` a day (40, about $0.01 each), and stops the moment a visitor's film needs the machines. the dashboard's "Make MP4s ahead" switch turns it off in a second. the operator's own videos don't get one. logs: `video.render.stored` with `ahead`, `video.render.ahead_skipped`, `video.render.gave_way`.
- `/api/video/render` and `/api/video/generate` must not trace the chromium launcher (`check:video-tracing`). keep `segmentSignature` in step with `sign` in `segments.ts`.
- the bun dev server can't load the render externals: run `next dev` under node to test renders.

## ai visibility, admin, mcp

- never reword or drop the 12 `AI_VISIBILITY_PROMPTS`: their history is the trend. the weekly panel is capped by `AI_PANEL_MAX_USD`. every chatgpt web search bills the openai credit, so chatgpt with search runs on mondays and thursdays in the daily check and in the month's first week in the panel; the rest runs every time.
- the dashboard is not on gitdiagram.com: it runs on `ahmed-vps` (`workers/admin`, user service `gitdiagram-admin`) at `vps.ahmedkhaleel.com/gitdiagram/`, signing in to the admin api with `VIDEO_ADMIN_TOKEN` (`~/.config/gitdiagram/video-admin-token`). ship it with `workers/admin/deploy.sh`. operator mode on gitdiagram.com (regenerate, no limits) comes from its one-time "open as operator" link.
- its Money tab shows what diagrams cost a day and who drew them (`workers/admin/src/costs.ts`, history in `~/.local/state/gitdiagram-admin/diagram-costs.json`: keep it, the logs behind sarvam's days last about a week). openai's part is its own bill for luna, sarvam's is the 5% log sample scaled up. sarvam has no balance api: type the one its billing page shows into the tab now and then, as runs outside the site (tests, experiments) aren't taken off.
- its Usage tab (`workers/admin/src/usage.ts`) keeps every count's history in `~/.local/state/gitdiagram-admin/usage.json`, read from PostHog (me in Ancaster left out), the state worker, Stripe and GitHub. money paid outside Stripe (a bank transfer) goes in by hand in `workers/admin/src/off-stripe.ts`. its People card lists every account that installed the GitHub app (`workers/admin/src/people.ts`, key `~/.config/gitdiagram/github-connect-app.pem`), with their public GitHub profiles. every 10 minutes it asks GitHub only for new installs. it reads the whole list (minutes) once a day, or when GitHub's count shows someone left, at most every 6 hours: an uninstall can stay listed for up to 6 hours, a rename for a day. diagrams before PostHog counted them (Sep 29, 2026) come from the browse index: one per public repo, on the day it was last made. deleting the file re-reads all of PostHog (about 2 minutes). PostHog runs only a few queries at once: keep any new reader in its queue.
- `/mcp` is public, read-only and never starts a generation. **the tool descriptions are what make agents pick gitdiagram: edit them with care.** keep `server.json`'s version equal to `MCP_SERVER_VERSION`.
- the edge worker answers mcp handshakes, pings, notifications and lists itself, with what the build's own server said (`scripts/mcp-edge-answers.mjs` records it, `src/lib/mcp-edge.ts` picks it). tool calls and anything unusual go to the server. handshakes also go on to it after the answer, which is how sessions are counted and the local server stays warm for diagram runs. to send everything to the server again without a deploy: `echo 1 | bunx wrangler secret put MCP_FROM_SERVER -c wrangler.edge.jsonc` (undo with `secret delete`).
- the markdown twin is chosen by `.md` or `Accept: text/markdown`, never by user agent. it is rendered on every request and never stored, so every answer says `no-store` and a new diagram or video has nothing to refresh there.
- a repo page whose read succeeded with no diagram is `noindex`. a failed read never is.
- google gets structured diagrams for repos with 500+ stars, plus individually reviewed smaller projects with repeat search demand (`src/features/seo/reviewed-diagrams.json`). check the public github name, page content and linked source before adding a project. the page checks depth again after redraws. keep the default for videos, hubs and related links. the restriction applies to googlebot alone. the cause of the dec 20 drop is unconfirmed.
- an owner who wants their repo page out of google: one line in `src/lib/noindex-repos.ts` (noindex, header and sitemap). robots.txt stays open.

## known weak spot

the audience and country rules trust headers the worker writes. on any host that doesn't rewrite them a caller can forge them: pause videos from the dashboard before sending real traffic to such a host.
