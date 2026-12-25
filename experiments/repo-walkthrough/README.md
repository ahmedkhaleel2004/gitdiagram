# A longer explanation for well-known repositories (2026-12-25)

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

21 of 21 written: ₹2.61 ($0.028) of the Sarvam credit and 97 seconds each. For 1,000:
$28 and 9 hours, 3 at a time. DeepSeek's launch price ends with 2026.

Drawing an old diagram again (15 real ones, nothing stored, `redraw-cost.ts`): $0.0006
and 3.2 s. For 1,000: $0.60, and 3.9 hours with the 10 s rest between them.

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
