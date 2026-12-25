# Traffic protection

Repository browsing must not regenerate unchanged pages and social images for
every crawler visit. Repository pages are cached for six hours and social
images for one day. Successful public generations immediately invalidate the
page and image route for normalized and requested URL casing, the README
picture and the watch page. The Markdown twin is rendered on every request and
never stored: nearly every request is for a different repository. Both
social metadata fields use the same Open Graph image; old Twitter image URLs
redirect without rendering a second image. Mixed-case repository and image URLs
redirect to lowercase cache entries. Browse links only load a repository page
when opened; they do not prefetch every visible result. Once idle, browse asks
for one page, the example address `/user/repo`: the same cached answer for
everyone, which brings the repository page's code
(`src/components/generation/warm-repository-code.ts`).

The rules below came from Vercel's firewall and were carried over when the
site moved to Cloudflare. They now live in two places.

## In the Worker (deployed with the site)

`edgeDecision` in `src/lib/cloudflare-edge.ts`, applied by `cloudflare/edge.ts`
and `cloudflare/worker.ts`; `src/lib/cloudflare-edge.test.ts` covers it.

| Rule                    | Matches                                                                                                                            | Action |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Generation rate limits  | `/api/generate/stream` (20 a minute per address), `/api/generate/cost` and `/api/generate/cancel` (60), `/api/diagram-state` (120) | 429    |
| Container wake-up limit | `/api/video/generate` and `/api/video/render` (30 a minute per address)                                                            | 429    |
| Repository page limit   | `/[username]/[repo]`, its `/llms.txt` and social images, 120 a minute per address; crawlers Cloudflare has verified are exempt     | 429    |
| Scanner paths           | Paths only vulnerability scanners ask for                                                                                          | 404    |

The limits themselves are the `ratelimits` bindings in `wrangler.jsonc`.

## On the zone (Cloudflare dashboard, Security > WAF)

Managed separately from deployments.

| Rule                            | Conditions                                                                                                                                          | Action                  |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| Machine endpoints               | `/mcp`, the PostHog proxy path, `/api/internal/*`, `/api/admin/presence-feed`                                                                       | Skip (never challenged) |
| Repository scraper verification | Repository pages, from AS37963, AS212317 or AS213230, or with one of the two user agents below                                                      | Managed challenge       |
| Homepage bot verification       | Pages (not `/api/`, `/_next/`, `/mcp`, `.md`, markdown requests, static files) from HostRoyale (AS203020, AS207990) or Vultr (AS20473); verified bots are exempt                                   | Managed challenge       |
| Cost guardrail                  | One address making 100 requests that run the Worker in 10 seconds; static files, the machine endpoints and verified search crawlers are not counted | Block for 10 seconds    |

The challenge conditions were selected after observing repeated bulk
repository crawls. The crawler rotated Safari and Chrome signatures, then
switched to other hosting networks, so the rule matches either the source
networks or these exact user agents, always restricted to repository pages:

```text
Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0.1 Safari/605.1.15
Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36
```

The homepage bot (December 2026) was headless Chrome through rotating
HostRoyale and Vultr proxies: Windows Chrome, invented time zones and
languages, the homepage and then one repository page, never a click. It added
about 13,000 fake visitors in a day to analytics and sponsor impressions.

Real browsers matching those conditions must complete verification. Other
ordinary traffic, Googlebot, Bingbot, and social link preview clients do not
match. No crawler is refused by name since 2026-11-09 (ClaudeBot, Amazonbot and Brightbot were, while pages cost Vercel function time); they share the repository page limit.

## Changing a rule

Inspect the zone rules in the dashboard, or with the API:
`GET /zones/<zone-id>/rulesets/phases/http_request_firewall_custom/entrypoint`
and `.../phases/http_ratelimit/entrypoint`. Before changing one, look at the
traffic it matches (Security > Events, or `bunx wrangler tail gitdiagram`) and
use PostHog for browser behaviour. Verify both matching traffic and ordinary
requests afterwards. Event counts are request volume, not unique visitors.

If a zone rule starts matching legitimate traffic, switch only that rule's
action to Log. A Worker rule changes in code and ships with a deploy.
