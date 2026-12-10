# Architecture

[← README](../README.md)

## Stack

- **Application:** Next.js 16 App Router, React 19, TypeScript, Tailwind CSS, and Radix UI
- **Generation API:** same-origin Next.js Route Handlers
- **Storage:** Cloudflare R2 for diagram artifacts
- **Coordination:** Upstash Redis for quota accounting, cancellation, locks, and short-lived failure state
- **AI:** OpenAI, OpenRouter or Meta through `AI_PROVIDER`
- **Analytics:** PostHog
- **Deployment:** Cloudflare Workers through OpenNext (four Workers from one build), with Cloudflare Containers for MP4 renders; an offline Railway/Docker recipe is retained for disaster recovery

There is no separate FastAPI implementation, Postgres database, or Neon runtime.

The same application also serves feature-flagged explainer videos (`/api/video/*`, the `/[username]/[repo]/video` watch page and the `/videos` gallery; Claude/GPT scripts and scenes, OpenRouter narration, MP4s rendered with headless Chromium and ffmpeg) and the admin API (`/api/admin/*`) behind the operator dashboard, which runs on the operator's own server (`workers/admin`, at vps.ahmedkhaleel.com/gitdiagram/) and takes live presence from a separate Cloudflare Worker (`workers/presence`). See the "Explainer videos" and "Operator dashboard" sections of [CLAUDE.md](../CLAUDE.md) for how they work.

## Production architecture

The Workers serve both the UI and the generation endpoints:

- `/api/generate/cost` estimates a run after bounded GitHub ingestion, same-origin and rate limited.
- `/api/generate/stream` streams Server-Sent Events for explanation and graph progress.
- `/api/generate/cancel` records authenticated, same-origin cancellation signals.
- `/api/diagram-state` reads and writes the persisted result contract.
- `/api/healthz` provides a lightweight deployment health check.

Long-running generation uses a 300-second route budget with a shorter application deadline so quota reconciliation and persistence still have time to finish. Requests use explicit upstream deadlines, retries, structured logs, heartbeats, and distributed cancellation rather than process-local state.

The default managed OpenAI pipeline uses one GPT-6 Luna request at low reasoning to produce a source-grounded graph and short streamed overview. The model returns a compact graph without redundant descriptions or type captions. Graphs are validated and compiled deterministically; additional Luna calls are reserved for structural repairs at medium reasoning or one recovery after an 18-second slow request. The slow connection is cancelled before its replacement starts; its unavailable partial usage is included as an estimated cost. Managed GPT-6 Luna and GPT-5.6 requests explicitly use Fast mode (`service_tier: "priority"`); estimates include its premium, and final costs use the model and tier actually served. User-supplied keys retain standard service and their configured model. Explicit model overrides and OpenRouter retain the two-stage pipeline. Output token estimates reserve quota but do not cap provider output.

The same Next.js application also builds into a minimal, non-root standalone Docker image: the render containers run it, and it could run on Railway. No Railway service, source connection, or Railway domain is kept live. The checked-in `Dockerfile` and `railway.json` are a cold recovery recipe that can recreate the full application later without reviving a second backend implementation. See [deployment-failover.md](deployment-failover.md).

## How generation works

1. GitDiagram fetches the repository's default branch and recursive tree through the GitHub API. A public README is read from GitHub's file host (no API limit), checked against the blob hash in the same tree listing; a private one, or one the listing leaves unclear, comes from the API. When GitHub returns a partial (truncated) tree for a very large repository, the listing is kept and top-level folders it left out are read one level deep, so big repositories still get a diagram; the model only sees a bounded excerpt of the tree either way. An oversized README is rejected before model work begins.
2. GitDiagram fetches bounded, integrity-checked source excerpts. Selection favors substantive runtime modules, distributes excerpts across long files, and preserves import bindings for sampled calls.
3. One managed Luna request streams a short architecture overview followed by a strict graph: groups, nodes, edges, shapes, labels, and repository paths. Explicit model overrides and user-supplied keys retain the separate explanation/graph flow.
4. The server validates identifiers, graph connectivity, limits, and every linked path against the actual repository. Invalid output is retried with focused feedback.
5. A deterministic compiler converts the validated AST to Mermaid with total text escaping and GitHub-only links.
6. The browser sanitizes the source, renders Mermaid with `securityLevel: "antiscript"` and `htmlLabels: false`, sanitizes the resulting SVG with DOMPurify, and enforces the GitHub-only link allowlist again. Mermaid's `strict` mode is not usable because it disables the `click` directives that make nodes link to GitHub, so the allowlist enforcement carries that weight.
7. Successful artifacts and terminal audit state are persisted so later visits can reopen the diagram without another model call.
8. A public diagram is also laid out ahead of time: a render container opens `public/diagram-layout/engine.html` in headless Chromium, which runs the browser's own layout code (`src/features/diagram/compute-layout.ts`: Mermaid, ELK, sanitizing, link rules, then `extractLayout`), and the layout is stored next to the diagram in the public bucket (`diagram-layout/v2/{owner}/{repo}/{layout version}.json`, naming the diagram by a hash of its source; one folder per repository, so `scripts/delete-diagram.ts` removes every version). The repository page preloads it (`/api/diagram-layout/{owner}/{repo}?v=&h=`), which answers only while that hash is the repository's public diagram and is shared from the cache for a day (the page itself now reads it on the server, see below), and the viewer draws it without loading Mermaid or ELK, after checking it field by field (`layout-check.ts`: shape, sizes, the diagram's own parts, GitHub-only links). A missing or mismatched layout is logged and the browser lays the diagram out itself, as before; the miss asks a container to lay it out for the next visit. Those asks are bounded, because the same containers render paid films: misses per address (`LIMIT_DIAGRAM_LAYOUT_MISS` on the servers), one ask per diagram hash at a time and a global budget per minute (Redis, `request.ts`), and on the container a short queue that answers busy at once, also while a film segment renders there (`compute.ts`). Text is measured in a font the site ships (Archivo, `public/diagram-layout/archivo-v1.woff2`), so a layout is the same in every browser. The layout version (`scripts/diagram-layout-version.mjs`) hashes the code and font that decide a layout; changing any of them starts every layout afresh. Private diagrams are never laid out on the server. The browse page's hover preview gets the stored layout with the diagram (`/api/diagram-preview?layout={version}` reads both at once and sends the layout only when its hash is the served diagram's; a miss is logged and asked for within the same limits) and draws it, checked the same way, in the frame the card opens (`src/components/browse-diagram-preview.tsx`); without one it lays the diagram out with `compute-layout.ts` and keeps it in the browser's layout cache, shared with the repository page. With the layout, the engine measures the diagram's text as the page draws it (the site's own fonts, copied in `public/diagram-layout/site-fonts/`, and the carved diagram's styles; `src/features/diagram/text-widths.ts`), stored with it. The repository page's server reads the stored layout alongside the diagram, checks layout and widths as strictly, weighs every carving the viewer would (`src/features/diagram/first-drawing.ts`) and draws the diagram into the HTML (`src/components/generation/diagram-poster.tsx`): the carving for a 402px phone and for a desk 1440 or wider, one shown by the pointer, sized and placed by the stylesheet with the viewer's own sums. It shows at first paint, before any of the page's code (and without it). The viewer gets the layout, widths and carvings with the page (no fetch, no measuring, one carving), draws the same picture in the same place and takes over; the server's drawing is never hydrated (an empty element in the browser). A room the server did not carve for gets its own carving, logged in the console; widths that measure more than 1px off in the browser (checked once it is idle) are measured again, logged. `scripts/check-diagram-fonts.mjs` fails the gate when next/font's files stop matching the copied ones.
9. The README picture (`/{owner}/{repo}/diagram.png`, also share cards) is drawn on the Worker with Satori and resvg (`src/server/og/`). It is drawn the first time it is asked for after a new diagram or new picture code, then stored next to the diagram (`diagram-picture/v1/{owner}/{repo}/{picture version}-{graph hash}.png`, only on Cloudflare; `scripts/diagram-picture-version.mjs` hashes the code and fonts that decide its look) and read from there, so deploys don't redraw it. The pictures use no box-shadows or filters: Satori draws each as a mask the size of the whole picture plus a blur, which took pictures past the Worker's 30 s CPU limit; raised keys and pockets are built from plain fills (`e6.tsx`), about 0.5–1 s of CPU on Workers. A picture that can't be drawn answers a plain 500, logged as `diagram_picture.draw_failed`.

The full Mermaid parser remains in the test suite as a compiler contract test. It is deliberately not loaded into the production generation function, keeping the server bundle small without weakening diagram validation or browser safety.

## State

- **Successful public generations:** R2 object keyed by repository
- **Successful private generations:** separate R2 namespace derived with a server-side secret
- **Complimentary quota and active cancellation tokens:** Upstash Redis
- **Terminal failures without a saved artifact:** short-lived Upstash state
- **Concurrent writes:** distributed lock plus newest-session-wins persistence
- **Browse index:** one generation at a time in the public bucket, committed by its manifest (`public/v3/_meta/browse-index-manifest.json.gz`: the count, the newest 2,000, the first 1,000 of Most stars and of Relevance). Each generation is written twice: a JSON snapshot (every entry) and the same entries in columns (`browse-index-compact-<generation>.bin.gz`, `src/features/browse/compact-index.ts`: the names in a few long strings, typed arrays, every order worked out when written). Searches and deep pages read the columns, about 25 MB in memory at 300k entries where the parsed JSON took about 100 MB of a 128 MB isolate; the JSON answers only for a generation written before the columns existed. The columns give back exactly what the JSON holds.
