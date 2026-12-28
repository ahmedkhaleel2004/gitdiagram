# Distribution hillclimb

Test one change per search surface against a control. Keep what wins.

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

All three rounds below ended on 2026-12-25 without a winner. On 2026-12-20
Google stopped showing nearly the whole site (352k impressions on Dec 19, 6k on
Dec 21), so no before and after can be compared. Every page is back to the
control title. "What is X?" reached more people, but it invited them to a page
that is not the project's own. The report scripts and the title list are in
git: `git show e95ca7c0:experiments/distribution-hillclimb/`.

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
  ahmed-vps. Use finalized days. Read it after about 10 days (Google has to
  re-crawl the pages first). Apply decisions only outside the 500 pages
  reserved for t2. From Dec 11 the report excludes all 500 from both periods
  and adds clicks and impressions across spellings of each URL.
- The old ±4% chance range was invalid: changing the prefix of
  an FNV hash and taking its last bit only repeated or flipped the same
  split. The t1 groups stayed fixed; every other draw mixes the hash.
- Dec 14 readout (Nov 27–Dec 3 against Dec 7–12, t2's 500 pages out of both):
  199 matched pages (93 control, 106 variant). Variant −15.8% against
  control, chance range −19.7% to +23.0%: no clear difference, leaning
  toward the control. Totals mean nothing here: one new page
  (aaffffffffff123-lang/block-puzzle, control, 2,413 clicks) is most of the
  control's clicks. Left running.
- Dec 21 readout (Nov 21–Dec 3 against Dec 7–19). On click-through rate the
  control wins: variant −21.6%, chance −14.5% to +15.5%. That was the wrong
  measure. Google shows the variant far more (pages with 50+ impressions Dec
  13–19: 624 control, 1,270 variant, against 576 and 581 before launch), and
  extra impressions pull the rate down. On clicks, at most 20 a page, the
  variant leads: +35.6%, chance −17.5% to +21.9%. Impressions +65.8% (chance
  −8.4% to +9.6%). Pages with a click +19.9% (chance −12.1% to +14.2%). It
  also led on clicks in Dec 7–12 and Dec 13–19 taken alone, and the same
  check on the days before launch shows nothing.
- Result: void. A check on fresh days from Dec 20 was planned before anything
  shipped, but Google's drop landed on its first day and the test ended Dec 25.
  The +35.6% was never confirmed.
- The title did not single out its pages in the drop. Impressions a day, at
  most 500 a page over each period, Dec 13–19 against Dec 21–24: control
  22,582 to 1,715 (−92%), variant 41,641 to 2,568 (−94%). This can't rule out
  the changed titles hurting the whole site at once.
- Judge every title round on clicks. t2's report compares click rates, so
  read its impressions and total clicks beside them.

### t2-project-titles (launched Dec 11, 2026)

Does explaining a specific feature in the title earn more clicks? For example,
“How Obamify Turns One Image Into Another”.

- The 500 public repos with the most Google Web impressions Dec 3–9,
  grouped by their t1 title style and paired by adjacent traffic rank.
  Within each pair a coin flip selected one custom title, written from
  the public explanation. For reproducibility the first byte of SHA-256 of
  `t2:0:<higher-ranked zero-based rank>` picks the first page if odd.
- Keep the 250 pairs in `src/features/seo/project-titles.json` fixed. The
  controls keep their t1 titles even if other pages change. The custom titles
  also appear in social previews and article headlines.
- Run `bun experiments/distribution-hillclimb/project-title-report.ts`
  after Dec 12–Jan 1 inclusive is final. Use `--baseline` for Dec 3–9 alone.
  Compare the change in click rate in percentage points within each pair.
  Weight pairs equally. Count zero clicks. Report missing pages separately
  and score complete pairs. The totals alone can be skewed by one hot repo.
- Check the 95% interval, two-sided paired randomization test (p < 0.05),
  missing pages, recrawls and total clicks before expanding. If the evidence
  is unclear, say so. Only a clear win warrants generating titles for new
  diagrams.

### i1-diagram-png (Google Images, Dec 11, 2026)

- The sitemap names the existing diagram PNG for 493 of the 1,000 public
  graphs in the Nov 9 most-starred list. The other 507 keep plain entries.
  No change to page titles, previews or HTML. Only listed pages qualify.
- Run `bun experiments/distribution-hillclimb/image-test-report.ts START END`
  with inclusive dates (YYYY-MM-DD). Keep the list fixed during the test.
- Baseline Nov 12 to Dec 9, 28 days. Google Images showed 24 of the 493
  test pages (616 impressions) and 12 of the 507 controls (528). Neither
  group got a click. Across the site there were 9 clicks.
- Compare the change in share of pages shown from baseline for each group
  after four full weeks. The groups started at different levels. Check
  clicks separately before expanding. More impressions alone do not
  establish a traffic gain.
