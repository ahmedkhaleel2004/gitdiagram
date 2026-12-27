# History

Dated background that used to sit in `CLAUDE.md`. Nothing here is a rule or a statement about the present: `CLAUDE.md` is. Newest first.

The longer `CLAUDE.md` from before the cleanup of 2026-10-06, with more detail per feature (model choices, limits and their defaults, render timings, cache internals), is in git: `git show 3bb4210:CLAUDE.md`. Its statements about hosting ("Vercel serves gitdiagram.com until the DNS cutover") were already out of date when it was replaced.

## The site before the E6 redesign

The old site's source was kept in `legacy/` until 2026-12-25. It is the tag `pre-e6` (commit `ea997a71`): `git checkout pre-e6` runs it, `git show pre-e6:src/<file>` reads one file.

## 2026-10-20: deploys made faster

Measured on GitHub's runner (4 processors), whole Cloudflare workflow from push to done.

- Before: about 2 min 10 s when the render containers' image was unchanged, about 5 min 40 s when it changed (5 of the 8 deploys before it). Of those 5:40, about 3 minutes went to the image: a second Next build with its type check (about 46 s), Chromium installed again (33 s), and the whole image pushed again, its 700 MB Chromium layer alone taking about 75 s, because a fresh runner has no Docker layers and a rebuilt layer gets a new digest. The site's own build was about 60 s, 19 s of it Next's single-threaded type check, with no build cache kept; the two servers uploaded one after the other (about 36 s).
- After (commits `27a448e` and `225bc11`): 1 min 51 s for an unchanged image (the first run, with an empty build cache), 2 min 20 s for a changed image with the image's own build cache still empty. With a warm cache the image step measured 54 s in the lab against 79 s cold, so a changed image should now take about 2 minutes (an estimate).
- What did it: Turbopack's `.next/cache` kept between deploys (site build about 60 s to about 20 s); the image built in the background with BuildKit from the last image's layers (`buildcache` tag), so Chromium is never reinstalled or re-uploaded, `COPY --link` (no download of the Chromium layer to add the app on top), the dependencies mounted instead of copied (about 13 s), and its own Turbopack cache (its Next build 33 s to 7 s); types checked once, by TypeScript 7 after the build (about 6 s); the servers uploaded together.
- The image starts building at the start of the deploy, beside the site's build, not after it: although the two share the 4 processors (without the caches each build took twice as long), with the caches it measured 15 to 20 s faster.
- Not done: caching `node_modules` instead of Bun's package cache (about 5 s at best), a bigger runner (paid), skipping the image's Next build altogether by reusing the site's (the two builds differ: the site's drops the proxy and has the public keys compiled in).

## 2026-10-06: CLAUDE.md cleaned up

Checked that day: gitdiagram.com answered `server: cloudflare` with OpenNext headers; nameservers were Cloudflare's; the four Workers were deployed at commit `3bb4210`; Vercel was still building every push to `main` (last production build about 10 hours earlier). Corrected in the rewrite:

- Hosting: Cloudflare is production, Vercel the rollback (the file said the reverse in five places).
- Renders run on the pool instance the film hashes to (`renderInstance`); one paragraph still said always `render-0`.
- Explainer videos were described as feature-flagged; they are on in production.
- The geolocation headers the audience rules read are written by the Worker, not by Vercel.

## 2026-10-02: moved from Vercel to Cloudflare

- Nameservers moved from Vercel to Cloudflare at about 05:00; apex and `www` were switched to proxied at 10:13 UTC, which made the Worker production. Rollback at the time: set both records back to DNS-only.
- The full log of the move (decisions, measurements, cost tables, the DNS record ids, the Vercel wind-down steps nobody had run yet) is on `ahmed-vps` at `~/repos/general/gitdiagram-cloudflare/STATUS.md`. It is long and written as it happened, so older paragraphs in it are superseded by later ones.
- The site started as one Worker and was split the same day into four (edge, site, placed server, local server). Reason: with every request sharing a few isolates that also held the whole browse index, the index cron, a sitemap render or a few diagram runs at once pushed an isolate past 128 MB and cut off the streams beside it.
- Faults found on the first day live, each now a rule in `CLAUDE.md` under "Workers are not Node": `redirect: "error"` throwing (170 diagrams stored between 10:13 and 11:25 UTC were drawn from the README alone; the affected ones were regenerated), shared promises hanging an isolate, OpenAI refusing calls by the visitor's country, the AWS SDK's socket handler dropping R2 calls, an uncached fetch failing cached pages, IndexNow refusing Workers' addresses.
- Measured on staging that day: a render instance peaks at 1.8 GiB with both Chromiums busy and is processor-bound; ten generations at once need about 0.45 GiB. Eight renders at once took about 85 s each with the overflow instances, 175 s without.
- Cost at the time: Vercel about US$100 a month; Cloudflare estimated at $55 to $75 for the same traffic. `bun run cf:usage --site` gives today's figure.
- The `Cost watch` window was widened from three hours to six after staging load tests tripped it twice.

## Before 2026-10-02

- Production was Vercel. `Dockerfile` and `railway.json` were kept as an offline Railway recovery recipe (`docs/deployment-failover.md`); no Railway service was running.
- Model and voice choices for videos came from blind comparisons kept in `experiments/video-models/`, `experiments/video-bespoke/`, `experiments/video-practical/` and `experiments/voices/`.
