# Cheaper lanes for GPT-6 Luna (2026-12-21)

**Verdict: stay on the standard lane, and cache only the instructions. Flex is
half price but far too slow for someone waiting.**

The production request (same system prompt, schema and effort) on the nine
prompts saved by `experiments/diagram-savant`, each made unique so no sample
read another's cache. Every completed answer was valid.

| Setup | Completed | First text, median | Whole diagram, median (max) | Cost |
| --- | --- | --- | --- | --- |
| standard | 18/18 | 2.6 s | 9.3 s (13.0) | $0.00250 |
| standard, instructions cached only | 18/18 | 2.5 s | 9.5 s (12.9) | $0.00219 |
| flex | 8/12 | 12.6 s | 46.0 s (50.6) | $0.00129 |
| flex, instructions cached only | 12/13 | 15.0 s | 44.4 s (61.3) | $0.00107 |

- The two standard rows ran together. The flex rows ran just before, beside
  another 13/13 standard calls (10.6 s median). That run was cut short by its
  time limit, so its arms have uneven counts.
- Every flex failure was `flex_unavailable` (HTTP 429, not billed).
- By default OpenAI writes the whole prompt to its cache at 1.25x the input
  price. A repository's part is almost never sent twice, so that was waste.
  An explicit breakpoint after the instructions keeps the reads and drops the
  writes: 12% off a diagram.
- One afternoon's timing. Flex speed changes with OpenAI's load.

`bun --conditions=react-server experiments/diagram-flex/run.ts <label> <samples> <arms>`,
then `python3 experiments/diagram-flex/report.py <label>`.
