# A longer explanation for well-known repositories (2026-12-25)

## Second round: truth first

**Verdict: 2.1 to 2.5% of claims have a wrong detail, down from 12%.** Judged blind by
GPT-6.2 Sol on repositories drawn at random from the 1,000 most worth it, none used before.

|                                | First version, 20 | Second version, 20 fresh | With the last check, 12 fresh |
| ------------------------------ | ----------------- | ------------------------ | ----------------------------- |
| Claims                         | 547               | 404                      | 234                           |
| With a wrong detail            | 65 (12%)          | 10 (2.5%)                | 5 (2.1%)                      |
| Of these: wrong place / order  | not asked         | 3 / 0                    | 0 / 0                         |
| Neither shown nor contradicted | 44 (8%)           | 5 (1%)                   | 4 (2%)                        |
| Preferred to the overview      | 20 of 20          | 16, 3 lost, 1 even       | 9, 3 lost                     |
| Median length, characters      | 6,153             | about 2,000              | 1,637                         |

The price is depth: 8.4 of 10 before, 6.5 now (the overview: 5.1).

What was wrong with the 65: half were true of the ordinary case and passed over a second
branch; a quarter were a second fact tied to a true first one; a sixth credited a
neighbouring function; the rest told an order or a consequence the code does not show.

What did it:

- **One fact in one short sentence.** Of the 547, claims under 200 characters were wrong 7%
  of the time, longer ones 14%; after a strict check 1.2% against 10%.
- **Nothing is reworded.** A claim is right as written or goes.
- **The checkers read whole definitions** and the lines that call them, not windows.
  GLM-5.3 Flash found 39 of 59 known mistakes that way, Gemma 4 found 18 (some others).
  GLM-5.3 costs fifteen times as much and found no more.
- **No "Design choices".** Three of the three mistakes in a pilot of 158 claims were there.
- **A last check of the link alone**, with the list of what else the file defines: it struck
  2 of 3 wrong places and 15 of 339 right claims. A rule in code drops a step that jumps
  from `measure` to its twin `a_measure`.

By hand: 51 surviving claims of 17 repositories beside their code. 50 hold; one is too
strong (TimeCopilot turns intervals into quantiles only when quantiles are asked for), and
the reviewer had passed it. Four links open a one-line wrapper or a type's declaration. The
reviewer was too hard on idroid's `main` ("installs a SIGSYS handler": it calls the
installer) and on rclone's exit code, and right about deepeval's twin.

It costs more: see below. `places.ts`, `checkers.ts` and `by-hand.ts` are this round's tools.

## First round

**Verdict: clearly better than the overview it replaces, but not free of mistakes.** On
20 repositories never used for tuning, a model that neither wrote nor checked the texts
(GPT-6.2 Sol, blind, order drawn by name) preferred the new text 20 to 0. It also found
a wrong detail in 12% of the new claims.

|                                     | Overview today  | New explanation |
| ----------------------------------- | --------------- | --------------- |
| Preferred                           | 0               | 20              |
| Truth / depth / clarity, mean of 10 | 5.3 / 4.1 / 5.3 | 7.8 / 8.4 / 7.6 |
| Statements read                     | 356             | 547             |
| Right                               | 168 (47%)       | 438 (80%)       |
| At least one wrong detail           | 22 (6%)         | 65 (12%)        |
| Neither shown nor contradicted      | 166 (47%)       | 44 (8%)         |
| Median length, characters           | 1,987           | 6,153           |

A new claim is two or three sentences and counts as wrong when one detail is. Of the
statements that could be decided, 13% of the new and 12% of the old were wrong. Many of
the 65 are fine points (an empty `CI` value, Java `Error`s, a crash in the project's own
code). Some would mislead: which file validates, what comes first. The reviewer saw the
cited files cut to about 190,000 characters, which is why some are "not shown".

8 of the 20 old pages had no components or connections at all.

## What the pages lacked

Eight of our pages (FastAPI, Redis, Excalidraw, Caddy, Ruff, Flask, Ollama, n8n) beside
DeepWiki (through its public MCP server) and the projects' own documents. Zread answered
scripts with 403 and was not read.

- Ours named features and then spoke about their own reading ("unsampled relationships
  are marked dashed").
- The projects' best pages tell a sequence (Flask's numbered life of a request) or an
  invariant (Caddy: a new config replaces the whole old one, or nothing changes).
- DeepWiki has both, in 350,000 to 1,500,000 characters a repository. Nobody reads that to
  learn how a thing is built.

So: one path from the entry point to the result, who owns what, the choices a newcomer
would not guess, and where to start reading, on one page, each claim with a link to its line.

## What did it

- **Whole functions, chosen first.** A first request picks 10 to 16 files and the names in
  them; long files are cut around those names.
- **"Explain first, name second."** The first prompt gave an index of function names.
- **Code checks the places.** A claim whose name is not in the file it cites goes, and so
  does one with a name in backticks that nobody wrote.
- **A second model judges each sentence, with a quote and its strongest doubt.** Judging
  whole claims let 12 of 57 wrong ones through on two tuned repositories; this let 4 through.
- **Files outside what was read.** Of Linux 384 files are read, nearly all drivers. The
  first request may name any file in the tree, which is then read at the same commit.

## Cost and time

Second version: ₹4.61 ($0.050) and 96 s for each one written, failures included; for 1,000 that is
$50 of the Sarvam credit and 9 hours, 3 at a time. About one in five of the top 1,000 has too little code and costs nothing. Drawing an old diagram again (15 real ones, nothing stored,
`redraw-cost.ts`): $0.0006 and 3.2 s.

## Limits

- The reviewer is one model. Ten claims it called right were opened by hand: every link
  led to the right definition, and those whose code was in view held.
- An explanation is as old as its commit. The links stay right; the text does not follow
  the code until it is written again.
- Repositories with under eight code files, and lists, courses and datasets, get none.

## Run it

```bash
bun --env-file=.env --conditions=react-server experiments/repo-walkthrough/write.ts <out dir> owner/repo ...
bun --env-file=.env --conditions=react-server experiments/repo-walkthrough/review.ts <out dir> owner/repo,...   # paid, about $0.10 each
WALKTHROUGH_STORE_DIR=<out dir> bun run dev   # the pages with them, nothing written to storage
```

Tests cost about $4.00: $2.22 of OpenAI and about $1.80 of the Sarvam credit.
