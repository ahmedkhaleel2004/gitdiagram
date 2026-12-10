# Distribution hillclimb

One change at a time, each measured against a control, keep what wins.

## Where visitors come from (2026-12-04)

- PostHog, sessions by first page, last 14 days (Ancaster excluded): 44k land
  straight on a repo page with no referrer (the github.com → gitdiagram.com
  address swap), 6.5k on the homepage with no referrer, 11k from Google
  (bing, brave, yahoo, baidu, yandex about 1k each), github.com 1k,
  chatgpt.com 0.9k, README badges about 230.
- Weekly people: about 45k in mid-September, 22–26k in late November.
- Searches for the brand ("gitdiagram" and misspellings) on Google: 1,886
  clicks the week of 2026-09-28, 519 the week of 2026-11-23. Awareness is
  fading; non-brand search is what grew.
- Google, 2026-11-26..12-02: 330k impressions, 3.7k clicks. By query: bare
  project names ("obamify", "wix3", "saimo tv") 274k impressions at 0.67%;
  "<name> github" 32k at 1.1%; anything with architecture/diagram/how it works
  6k at 3.3%; brand 2.5k at 42%. Repo pages sit around position 6 (desktop)
  and 10 (mobile).

So the largest lever a hidden change can reach is the click-through rate on
bare-name searches.

## Rounds

### t1-what-is: repo page titles (started 2026-12-04)

- Control: `Obamify architecture diagram: how spu7nix/obamify works`.
- Variant: `What is obamify? How spu7nix/obamify works (diagram)`, for people
  who search a project's name to find out what it is.
- From 2026-12-10 both arms spell names as GitHub does ("microsoft/TypeScript")
  and a title never opens in lowercase. Casing only, the same in both arms:
  no page changed arm and no wording changed.
- Half the pages each, by a stable hash (`TITLE_TEST`,
  `src/features/seo/repository-page.ts`). OG and JSON-LD titles follow.
- Score: `bun experiments/distribution-hillclimb/title-test-report.ts` on
  ahmed-vps. A dry run over two earlier weeks with no change put chance at
  about ±4% for one week of data. Read it after about 10 days (Google has to
  re-crawl the pages first). If the variant wins, make it the title for every
  page and start the next round; if it loses, set `TITLE_TEST` to the next
  variant or `null`.
- Result: pending.
