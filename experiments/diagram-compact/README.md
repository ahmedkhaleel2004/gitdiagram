# Diagrams for a seventh of the price (2026-12-21)

**Verdict: ship it.** DeepSeek V4.1 Flash on Sarvam draws 6 to 7 times more
diagrams per rupee, in 3 seconds instead of 7. It shows fewer core modules than
before and still more than GPT-6 Luna did.

Nine repositories nobody had looked at (frp, axum, Laravel, Nest, requests,
OkHttp, Redis, eShop, Mastodon), three diagrams each (Luna before: one, Luna
after: two):

|                            | DeepSeek before | DeepSeek after | Luna before    | Luna after  | GLM-5.3 Flash after |
| -------------------------- | --------------- | -------------- | -------------- | ----------- | ------------------- |
| Tokens in / out            | 19,898 / 3,305  | 3,282 / 795    | 18,004 / 1,651 | 2,897 / 839 | 2,829 / 1,040       |
| Cost of a diagram          | ₹0.438          | ₹0.063         | $0.0026        | $0.0007     | ₹0.068              |
| Usable diagrams per ₹1,000 | 2,286           | 15,811         |                |             | 14,687              |
| Whole diagram, median      | 7.0 s           | 3.0 s          | 9.7 s          | 6.9 s       | 3.2 s               |
| Usable                     | 27/27           | 27/27          | 9/9            | 18/18       | 27/27               |
| Core modules shown         | 80%             | 71%            | 57%            | 60%         | 53%                 |
| Arrows a reference backs   | 53%             | 67%            | 59%            | 85%         | 76%                 |
| Blind review: supported    | 76%             | 70%            | 69%            | 76% \*      |                     |
| Blind review: contradicted | 10.5%           | 11.2%          | 8.7%           | 6.8% \*     |                     |

The nine repositories of the earlier tests (their floor was 77/90 core modules
and 80% backed, both Luna's):

|                          | DeepSeek before | DeepSeek after | Luna before | Luna after | GLM after |
| ------------------------ | --------------- | -------------- | ----------- | ---------- | --------- |
| Core modules shown       | 94%             | 87%            | 84%         | 83%        | 83%       |
| Arrows a reference backs | 76%             | 86%            | 80%         | 92%        | 90%       |
| Cost of a diagram        | ₹0.377          | ₹0.055         | $0.0023     | $0.0007    | ₹0.058    |

\* before Luna's own sentence about how many parts to draw was added.

Cost counts the start of the prompt that every diagram shares as remembered
(₹0.25 a million) and the rest as new. OpenAI's free 9.5M tokens a day go from
about 540 diagrams to about 2,600.

## What changed

- **The answer is one line per node and arrow**, expanded to the stored graph:
  3,000 tokens became 800. Each group lists its nodes, a path is its shortest
  ending, and a file is cited only when neither end of the arrow shows it.
- **The model gets an index instead of code.** 40 files are still read in full,
  but it is shown who uses whom and by what name (`_auth.py(BasicAuth)`).
  Cutting the excerpts from 48,000 characters to almost none moved supported
  arrows by 2 points; adding the names won them back.
- **Core files come first in the index**, and the 12 largest files are always
  read. Without that a short index never reached Vite's real files: 10% of its
  core modules shown.
- **The notation is explained in the system prompt**, which is remembered.

## Wrong arrows

Of about 4,300 saved verdicts, an arrow was contradicted 2 to 4% of the time when
the caller's file names the other one, and a quarter to a third of the time when
neither names the other.
Two causes, two fixes:

- The index listed files that only a unit test or a type import mentions.
  They no longer count (`source-references.ts`).
- The model joined parts that sound related. Such an arrow is now dropped when
  the caller was read in full and neither file mentions the other
  (`edge-evidence.ts`): of 117 it removed or dashed in one review, 55% were
  wrong and 29% right.

## DeepSeek or GLM

On the same 18 repositories DeepSeek gives about 17,000 usable diagrams per
₹1,000 and GLM about 15,900, and DeepSeek shows more core modules. If DeepSeek's
price doubles after New Year it gives about 8,500, and GLM wins by nearly two to
one.

## Did not work

- All arrows of one caller on one line: no shorter, and 2 of 33 answers ran on
  until the token limit.
- Length limits inside the schema's patterns (`{1,72}`): Sarvam wrote 120 tokens a
  second instead of 300. `max_tokens` caps a runaway instead.
- Telling DeepSeek to draw 18 to 24 parts: core modules fell from 71% to 63%.
  Luna's rose from 57% to 60%, and from 70% to 75% on the second half, so only
  Luna is told.
- A 4,000 character index: 3 points more core modules on one half for a tenth
  more money.

## Limits

- The first two halves (`split.json`) were both used for tuning in the end: the
  second one exposed the Vite problem. The table is the third set. Luna's
  sentence was chosen with that set in view.
- "Backed" uses the same references as the check that drops arrows, so it flatters
  the new version. The blind review does not: there DeepSeek lost 6 points of
  supported arrows.
- Core modules were picked by hand from file lists, before any diagram was drawn.

## Run it

```bash
bun --conditions=react-server experiments/diagram-compact/prompts.ts <tag>            # the requests today's code would send
bun --conditions=react-server experiments/diagram-compact/run.ts <tag> 3 fresh        # 4 at a time: the live site shares the key
bun --conditions=react-server experiments/diagram-compact/score.ts <tag>@deepseekv4.1-flash-1214
bun --conditions=react-server experiments/diagram-compact/judge.ts <name> held 1 <arm> <arm>
```

`named.py` says which core modules a prompt even mentions, without asking a model:
look there first when a repository draws badly. `hostile.ts` times files made to be
slow. Cost: about ₹230 of the Sarvam credit, $0.26 of OpenAI, and one review of
nine repositories on the free judge balance.
