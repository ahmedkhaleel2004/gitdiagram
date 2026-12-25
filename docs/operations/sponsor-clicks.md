# Sponsor campaign reporting and scheduling

## Mermaid Chart (button test)

Not a sponsor slot: a paid test toward Mermaid Chart buying GitDiagram (Andrew
Firestone, thread "selling gitdiagram"). An "Edit in Mermaid" button on every
diagram page and new-diagram result screen (`edit-in-mermaid.tsx`,
`src/features/diagram/mermaid-chart.ts`) sends the diagram to Mermaid Chart's
save link, `https://mermaid.ai/app/plugin/save?state=pako:...&${params}` (the
live editor's own "save" link; Andy picked it over the playground link), with
`utm_source=gitdiagram`, `utm_medium=edit_in_mermaid`,
`utm_campaign=gitdiagram_edit_button`. Visitors sign in or sign up and the
diagram lands in their account. The state rides in the query, and mermaid.ai
refuses a request line over about 8 KB; real diagrams make links of about 2 KB.
Live
December 3, 2026 to February 1, 2027 (60 days), US$1,000, invoice
GD-2026-MERMAID-1 by ACH. Andy agreed to give an offer (or a no) within two
weeks after it ends. Keep the button live and the tags unchanged for the whole
60 days. Clicks: PostHog event `edit_in_mermaid_clicked`.

## Temporal

Two bookings from Temporal Technologies, Inc. (Teresa Czornyj, with Mike
Partin), agreed October 20, 2026 and billed together on Stripe invoice
NIKTVZPC-0001 (US$4,498, due November 6; their accounts team pays by bank
transfer). `temporal-2026-12` is the other shared website spot beside Sentry,
`2026-12-19T05:00:00Z` to `2027-01-18T05:00:00Z` ($999), rotating 50/50 with
it. `temporal-2027-01` is the exclusive campaign right after (website and
GitHub README, no Markdown line), to `2027-02-17T05:00:00Z` ($3,499). Clicks go
to `https://temporal.io/` with the UTM tags Teresa sent on December 4, 2026,
the same on every placement: `utm_source=gitdiagram`,
`utm_medium=sponsorship`, `utm_content=ai-homepage`, and
`utm_campaign=gitdiagram-shared-12-2026` for the shared spot or
`gitdiagram-exclusive-1-2027` for the exclusive one. The line, button and
horizontal wordmark are the ones previewed to them on October 19; each phase
has its own creative, so the exclusive line can change on its own. Paid in full: BILL
sent the US$4,498 by ACH on November 5, 2026 and it landed on November 9, 2026;
the Stripe invoice is marked paid out of band.

## Sentry

`sentry-2026-12` is a shared website spot (homepage, repository pages and
browse; no README) plus the labelled line in the Markdown twin of repository
pages (`markdown: true`). Signed contract October 13, 2026 (Functional
Software, Inc. dba Sentry; Matt Henderson, with Kaytlyn Fehr handling it from
December), paid by card on October 19, 2026 ($999, non-refundable). It starts
when Nango and MeteorOps end, `2026-12-19T05:00:00Z`, and runs 30 days to
`2027-01-18T05:00:00Z`. It rotates 50/50 with Temporal, the other shared
sponsor on those days (`pickSponsorCampaign`), as the contract allows. Clicks go
to the tracking link Sentry sent on October 20 (Kaytlyn),
`https://sentry.io/signup/`, with its own tags on every placement:
`utm_source=gitdiagram`, `utm_medium=partner`,
`utm_campaign=general-fy27q3-evergreen` and
`utm_content=partner-static-trysentry`. The line,
button text and wordmarks are the ones previewed to them on October 13; no
changes were asked for before they paid. Their first right to book the next
30 days was offered on October 14 and declined on October 15.

## MeteorOps

`meteorops-2026-11` is the other shared website spot beside Nango (homepage,
repository pages and browse; no README), paid on October 6, 2026 ($999). Same
30 days: `2026-11-19T05:00:00Z` to `2026-12-19T05:00:00Z`, rotating with Nango
(`pickSponsorCampaign`). Clicks go to `https://meteorops.com/` with the site's
default UTM tags (`utm_campaign=meteorops_30_days`); none were supplied. The
logo file (it includes the company name), line and button text are the ones
Michael Zion sent in the email thread. His button text is long, so on small
phones "Sponsored" sits to the right of the line instead of beside the button
(`longAction` in `sponsor-slot.tsx`, any button text over 20 characters).

## Nango

`nango-2026-11` is a shared website spot (homepage, repository pages and browse;
no README), paid on October 5, 2026 ($999). It starts when CodeRabbit ends,
`2026-11-19T05:00:00Z` (November 19, midnight Toronto), and runs 30 days to
`2026-12-19T05:00:00Z`. The other shared half is MeteorOps (above). Clicks go to the link Nango sent, with its own
`utm_source`, `utm_medium` and `utm_campaign` kept and only the
placement-specific `utm_content` added. Tagline and wordmarks are the ones
approved in the email thread and shown on its preview.

## CodeRabbit

[CodeRabbit campaign dashboard](https://us.posthog.com/project/113380/dashboard/2132862)
contains only `coderabbit-2026-10`, with fixed campaign dates and test events
excluded. It reports website ad loads, website clicks and CTR, clicks by all four
placements, daily results by placement, unique clicking browsers, and the $999
fee divided by all clicks. README clicks are separate from website CTR; README
impressions and CTR are unavailable. Blank CTR means no measured impressions.
Daily rows use the project's America/New_York timezone (matching Toronto).
The read-only sharing URL is kept out of the repository.

Sent ends at `2026-10-19T22:23:01.236Z` (October 19, 6:23 p.m. Toronto).
CodeRabbit takes over immediately, with those lead-in hours complimentary before
the booked October 20–November 18 run. It ends at `2026-11-19T05:00:00Z`
(November 19, midnight Toronto, after the daylight-saving change). Both campaigns
are exclusive. No renewal or rotation is configured for the paid CodeRabbit run.
Two shared campaigns booked for the same days rotate (`pickSponsorCampaign`); a
schedule test rejects any other overlap.

One provider per tab (`SponsorCampaignProvider` in the root layout) resolves
`/api/sponsor` against server time with no caching, and switches at the next
boundary even on an open page. It rechecks on tab focus at most once a minute
(always within a minute of a boundary). Every slot reads that state, so a slot
mounted later starts from the confirmed campaign. Until the server has answered,
the page keeps the campaign it was rendered with and records no impressions; the
browser clock is never used. This works on previously cached pages without a
launch-day deployment. When no campaign is active, the placement links to
`/advertise` as vacant inventory.

The GitHub `Sponsor README schedule` workflow updates only the marked sponsor
block using the same schedule and creative. It runs every 15 minutes (a no-op
unless the active campaign changed), so it follows any boundary in
`src/lib/sponsor-campaign.ts` without date-specific cron lines. GitHub may delay
scheduled jobs; the website handoff does not depend on Actions. The workflow is
also manually dispatchable. Its actions are pinned to commit SHAs, and the token
is only given to the push step. The script needs no packages, so the job runs it
without `bun install`.

Old README revisions keep their campaign-specific links, but a click on a
campaign that is not active (ended or not started) redirects to `/advertise` and
is not recorded. The same applies to a click from a stale cached page.

CodeRabbit uses the approved preview copy, official light/dark wordmarks, and the
current website layout. Its destination is `https://www.coderabbit.ai/`, with
`utm_source=gitdiagram`, `utm_medium=sponsorship`,
`utm_campaign=coderabbit_30_days`, and placement-specific `utm_content`.
No custom UTM link was supplied in the accepted email thread. If one is supplied,
set the campaign destination in `src/lib/sponsor-campaign.ts`; existing UTM
parameters are preserved and missing defaults filled in.

## Markdown placement

A booking can also buy a line in the Markdown twin of repository pages
(`/{owner}/{repo}.md`, what agents read): set `markdown: true` on its campaign.
Sentry's has it. The line reads `Sponsored by [Name](link): message
[action](link)`, under the page's links and above the overview, with the
creative's own name, message and button text. Its link is
`/out/{campaign}?placement=markdown`, so clicks are counted like any other
placement's and tagged `utm_content=markdown`, unless the sponsor's own link sets
`utm_content` (Sentry's does); fetches by automated agents are not counted as
clicks. There are no impressions for it: the dashboard counts known
agents' fetches of Markdown pages as a whole. The line appears and disappears on
the campaign's dates whatever is cached (the request is routed to a copy named
after the campaign), and two campaigns with the placement take hourly turns per
page as on the website.

## Website impressions

An impression is recorded immediately when the ad renders on a page, including
below the fold. There is **no viewport requirement or time threshold**. Each
campaign and placement counts once per page view: a visit to a pathname. React
re-renders and remounts on the same page do not add impressions (for example a
browse search, filter, sort or page change, or a diagram regenerate), nor do
query-string changes. Navigating to another pathname, or back again, starts a new
page view. This is a loaded ad count, not a claim that a visitor looked at the
ad. On diagram pages, the ad must actually render below a ready diagram before
its impression is recorded.

`POST /out/:campaign/impression` accepts only website placements, a page-view
UUID, and same-origin JSON. It uses `sponsor_impression` with the same anonymous
cookie as clicks. Inactive campaigns, previews, bots, speculative requests and
DNT/GPC opt-outs do not count. After the response, Redis (`SET NX`) accepts each
page view once and at most 120 impressions per network (IPv6 /48) and campaign
per hour; keys hold a hash of the network, never the IP. Across all networks a
campaign accepts at most `SPONSOR_IMPRESSIONS_PER_CAMPAIGN_HOUR` (default
100,000) impressions an hour; events past it are dropped and logged once as
`sponsor.campaign_ceiling.exceeded`. If Redis is down, impressions are recorded
without these checks. `?test=1` permits controlled, excluded verification events
before launch, but only from a browser in operator mode (opened from the dashboard); for anyone else
the flag is ignored. No page/repository path or visitor IP is sent with the
event. Website CTR divides website clicks by loaded website ads; it never
includes README clicks. As with clicks, blocked requests and unavailable
analytics can cause undercounting. Signups/conversions remain in the sponsor's
own analytics. Product Analytics has no PostHog billing cap (see [the PostHog
runbook](./posthog.md)).

### The Tencent crawler (rule since December 25, 2026)

An impression from Tencent's two cloud networks (AS132203 and AS45090) is not
counted. It is kept as `sponsor_impression_dropped`, with the same properties
and `drop_reason`, after the same duplicate and hourly checks, so adding it back
gives the count without the rule. The first such event marks when the rule
started: **do not compare impressions or CTR across that moment** without the
shares below. Stored counts were not changed. The ad still shows there, and
clicks are untouched (`impressionDropReason` in `src/server/sponsor-clicks.ts`).

The crawler opens repository pages in a real browser under Chrome and Safari
names. From December 19 to 25 (14:00 UTC) those networks sent 42,440
impressions, and Cloudflare's bot model called all but 20 automated. Estimated
crawler share of what was counted before the rule:

| Campaign   | Crawler impressions | Share |
| ---------- | ------------------: | ----: |
| Sentry     |              21,000 |   31% |
| Temporal   |              20,900 |   30% |
| Nango      |               8,500 |    4% |
| MeteorOps  |               8,200 |    4% |
| CodeRabbit |                 400 |  0.2% |

CodeRabbit also has about 3,300 from Alibaba Cloud on November 9, probably a
crawler too. Sentry and Temporal are up to when the rule was written.

- Cloudflare's bot score is not in a Worker's request on this plan, only in the
  zone's analytics, so the rule goes by network alone.
- Other clouds still count. Many of their impressions are automated, but VPNs,
  company networks and Cloudflare WARP share them.
- A request without a network number counts, and logs
  `sponsor.impression.network_unknown`.

Dropped by day, sponsor and reason, in PostHog SQL:

```sql
SELECT toDate(timestamp) AS day, properties.sponsor AS sponsor,
  properties.drop_reason AS reason, count() AS dropped
FROM events WHERE event = 'sponsor_impression_dropped'
GROUP BY day, sponsor, reason ORDER BY day
```

For the separate preview project, set `SPONSOR_PREVIEW_CAMPAIGN=coderabbit-2026-10`.
Production hostnames ignore that override. Preview visits never enter reporting.

## Sent

[Sent campaign dashboard](https://us.posthog.com/project/113380/dashboard/2114998)
is in the existing private PostHog project. It shows total clicks, unique
browsers, the $749 campaign fee divided by clicks so far, placement totals, and
daily clicks by placement. A read-only share link exposes this campaign dashboard
only, so Ahmed and Sent can use the same report and filters. Anyone with that link
can view it; keep the token-bearing URL out of this public repository. The rest of
the PostHog project remains private. Shared reports refresh periodically, so use
the same report and refresh time when comparing figures.

The Sent campaign runs from September 19, 2026 at 18:23:01 EDT to October 19 at
18:23:01 EDT. Dedicated click capture went live September 19 at 19:29:40 EDT; it cannot
reconstruct earlier README clicks. The dashboard uses these fixed campaign dates
and excludes events with `is_test: true`.

## Capture path

All four placements use `/out/<campaign-id>?placement=home|diagram|browse|readme`
(for example `/out/sent-2026-09` and `/out/coderabbit-2026-10`). For the active
campaign, the route immediately issues an uncached 302 to the sponsor with
`utm_source=gitdiagram`, `utm_medium=sponsorship`, the campaign's `utm_campaign`
(`sent_30_days` for Sent), and the placement's `utm_content`. Both README links
use `placement=readme`. Other campaigns redirect to `/advertise` (see above).

Next.js `after()` sends one `sponsor_click` event to the existing PostHog
project without holding up the redirect. Redis (`SET NX`) first accepts one
click per network (IPv6 /48), campaign and placement every 30 minutes, so repeat
clicks and replayed redirects count once, and at most
`SPONSOR_CLICKS_PER_CAMPAIGN_HOUR` (default 5,000) clicks per campaign an hour
across all networks (logged as `sponsor.campaign_ceiling.exceeded`); it fails
open if Redis is down. Capture has a three-second timeout and fails open for
navigation. Destinations and placements are allowlisted in code; URL parameters
cannot turn this into an arbitrary redirect.

Properties are `campaign`, `sponsor`, `placement`, and `is_test`. The anonymous
distinct ID uses a random first-party `gd_sponsor_visitor` cookie, valid for 30
days, scoped to `/out`, Secure, HttpOnly, and SameSite=Lax. It deduplicates browsers
across all four placements. No visitor IP, referrer, repository path, or raw user
agent is sent to PostHog; person-profile processing and GeoIP enrichment are
disabled for these events.

Only requests to the production hostnames count. HEAD requests, known bot/link
preview user agents, speculative prefetch requests, and DNT/GPC requests are
excluded. The links continue to work for excluded visitors. This is best-effort
bot filtering, not proof that every recorded click is human; the Redis dedupe
limits simple replays but not a botnet with many networks. Unique browsers are
not unique people: cookie clearing, private browsing and different devices can
increase the count. Placement-level uniques overlap; the total deduplicates them.

Counts measure outbound clicks, not confirmed destination page loads, signups,
sales, ad impressions or click-through rate. Conversion data requires Sent's
analytics. Product Analytics has no PostHog billing cap, so caps do not stop
ingestion; see [the PostHog runbook](./posthog.md). Do not add the existing
browser `$autocapture` events to these counts, as that would double-count
website clicks.

## Verification and future campaigns

Add `&test=1` to a placement URL for controlled production checks, from a
browser in operator mode (anyone else's flag is ignored). These clicks are
captured with `is_test: true`, skip the Redis dedupe, reach the sponsor even
outside the campaign dates, and are excluded from all dashboard tiles. Use HEAD
for routine URL checks without recording an event. Tests under
`src/server/sponsor-clicks.test.ts` cover attribution, anonymous identity, bot
and prefetch filtering, opt-outs, destination allowlisting, inactive campaigns,
dedupe, campaign ceilings, and capture failures.

Keep old campaign IDs in the schedule so historical README links resolve. Use a
new campaign ID and a dated dashboard so reports do not mix different paid runs.
Add new bookings to the schedule with a creative in `src/lib/sponsor-creative.ts`
(set `bookedFrom` if the paid run starts after a lead-in), then verify
start/end boundaries and README rendering before shipping. A new logo needs a
new file name in `public/sponsors`: those files are cached for a day plus a week,
and a test pins each file's hash. The /advertise availability line and booking
note follow the schedule. Billing is never renewed by the schedule.

Implementation references:
[Next.js after](https://nextjs.org/docs/app/api-reference/functions/after),
[PostHog capture API](https://posthog.com/docs/api/capture).
