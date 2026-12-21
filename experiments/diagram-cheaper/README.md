# Something cheaper than GPT-6 Luna (2026-12-21)

**Verdict: Qwen 4 35B (no thinking, cheapest host on OpenRouter) is the first
model that matches Luna for much less. Nothing free is usable.** Not in
production.

The nine saved prompts of `experiments/diagram-savant`. Arrows are from the
blind review (`audit.ts`, one diagram per repository); cost is what was billed,
Luna's at list price with explicit caching.

|                             | GPT-6 Luna | Qwen 4 35B   | DeepSeek V4.1 Flash 1214 | Solar Mini 4.5 | Luna, shorter file list |
| --------------------------- | ---------- | ------------ | ------------------------ | -------------- | ----------------------- |
| Arrows the code supports    | 172 (79%)  | 220 (75%)    | 254 (71%)                | 179 (66%)      | 157 (79%)               |
| Arrows the code contradicts | 26 (12%)   | 31 (11%)     | 58 (16%)                 | 56 (21%)       | 15 (8%)                 |
| Core modules shown          | 77/90      | 80/90        | 87/90                    | 78/90          | 70/90                   |
| Needed no second call       | 9/9        | 24/27        | 9/9                      | 9/9            | 9/9                     |
| Whole diagram, median       | about 10 s | 4 s (max 27) | 12 s                     | 14 s           | 10 s                    |
| Cost of a diagram           | $0.0022    | $0.0008      | $0.0018                  | $0.0012        | $0.0020                 |

- Muse Ember 1.1 has the best-supported graph (88% by static references, 83/90
  modules) but thinks its way back to Luna's price.
- Free models on OpenRouter (GLM 5.3, Intellect 4) answered 429 or broke off:
  0 of 6.
- Mistral 5, Hy4, MiniMax, Ling and Particle ran out of tokens while thinking,
  or broke the schema.
- Turning Luna's thinking off saves nothing. A file list grouped by folder saves
  about 8% but drew fewer core modules, so it stays out.
- OpenAI gives this account 10M free Luna tokens a day (about 750 diagrams,
  `incentivized-tier` in its usage API), only while the balance is above zero.

The test cost about $0.26 on OpenRouter and $0.05 of OpenAI credit.

`bun --conditions=react-server experiments/diagram-cheaper/run.ts 1 all qwen/qwen4-35b-a3b+none+cheap`, then `report.py`.
