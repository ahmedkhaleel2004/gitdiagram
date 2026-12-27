# Claude Opus 5.6 as the video director (2026-12-25)

Should Opus 5.6 write the scripts instead of Opus 5.5? Six repositories, two
scripts from each setup (36 scripts), through production's
`createFilmWriters`. Haiku 5.5 (medium) designed the first run's films. Claude
Opus 5.5 and GPT-6.2 Sol ranked the three scripts of each run blind, with the
repository material beside them.

**Verdict: Opus 5.6 at medium effort for the films that matter most, Sonnet 5.6
at medium for the rest (second round, below). Both judges put 5.5 last in all 12
comparisons. Writing the script takes about 25 s longer and a film costs about
$0.07 more.**

| Setup                    | Script time (max) | Models / film | Rank: Opus judge, Sol judge | Overall: Opus, Sol | Truth (both judges) | Design warnings, 6 films |
| ------------------------ | ----------------- | ------------- | --------------------------- | ------------------ | ------------------- | ------------------------ |
| Opus 5.5, low (was live) | 20 s (33)         | $0.148        | 3.00, 3.00                  | 5.5, 6.3           | 6.0                 | 21                       |
| Opus 5.6, low            | 42 s (46)         | $0.206        | 1.67, 1.83                  | 7.4, 8.0           | 8.0                 | 12                       |
| Opus 5.6, medium         | 45 s (48)         | $0.216        | 1.33, 1.17                  | 7.8, 8.7           | 8.2                 | 5                        |

- Same price per token. 5.6 writes about 5,000 tokens for a script at low
  effort where 5.5 writes about 2,000: that is the extra time and money.
- Every script fitted the word limit at the first try. 5.6 stays at 215 to 220
  words and 21 to 24 beats; 5.5 went to 233 words and down to 17 beats.
- Refusals (`refusals.ts`, six repositories, four of them security tools): the
  same two declined by both models (sqlmap, p-bitm).
- Ranks are out of three. The cost column is the script and the designer's cache
  prewarm; designing the scenes (a few cents) is the same step for every setup.

## Second round: Sonnet 5.6

Opus 5.6 on every film would cost about $280 a month at 27 films a day, over
the $200 Claude credit. `sonnet.ts` wrote one script per repository with Sonnet
5.6 and had Opus 5.5 alone rank it blind against the first run's Opus scripts.

| Setup              | Ranks of 4, six repositories | Overall | Truth | Script time |
| ------------------ | ---------------------------- | ------- | ----- | ----------- |
| Opus 5.6, medium   | 1 1 1 2 1 1                  | 8.2     | 8.2   | 47 s        |
| Sonnet 5.6, high   | 2 2 3 1 2 2                  | 7.2     | 7.3   | 68 s        |
| Sonnet 5.6, medium | 3 3 2 3 3 3                  | 6.7     | 6.8   | 33 s        |
| Opus 5.5, low      | 4 4 4 4 4 4                  | 4.8     | 5.3   | 20 s        |

Sonnet at medium cost $0.14 a script here, with a cache write production does
not make. High effort is better but takes twice as long. About 8% of films are
of repositories with 10,000 stars or more, so Opus there and Sonnet elsewhere
comes to about $195 a month with everything else on the Claude credit
(an estimate).

Limits: LLM judges reading scripts, not people watching films; no narration
was recorded. The design times are too noisy to compare.

Run with `. experiments/video-haiku-designer/env.sh`, then
`bun --conditions=react-server experiments/video-opus-5-6/run.ts`, with
`ANTHROPIC_BASE_URL` unset. Output in `out/` (ignored).
