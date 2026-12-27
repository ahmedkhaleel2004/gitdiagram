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

## Gemini Helium, for Google Cloud credits (2026-12-21)

**Verdict: Helium draws better diagrams than Luna and costs about 29 times as
much, so Google credits should not pay for diagrams.** Not in production.

Same nine prompts, one diagram each, all four reviewed blind together.

|                          | GPT-6 Luna | Gemini Helium | 3.1 Flash-Lite | 3.5 Flash-Lite |
| ------------------------ | ---------- | ------------- | -------------- | -------------- |
| Arrows the code supports | 174 (80%)  | 241 (89%)     | 81 (84%)       | 54 (86%)       |
| Core modules shown       | 77/90      | 75/90         | 48/90          | 36/72          |
| Whole diagram, median    | about 10 s | 30 s (max 39) | 7 s            | 3 s            |
| Cost of a diagram        | $0.0022    | $0.065        | $0.0084        | $0.0078        |

- Helium's first words take 6 to 20 seconds (median 13). Production retries at 18.
- At about 4,750 diagrams a day, $2,000 lasts about a week on Helium.
- Told to cover the whole repository (`+nudge`), 3.5 Flash-Lite got to 51/90
  modules and 108 arrows. Still half of Luna's.
- The judge's "contradicted" count for the same Luna diagrams moved from 31 to
  14 between two reviews, so only the supported share is quoted.
- Google refuses the schema's length limits, and without the id pattern its
  models write ids with dashes. `run.ts` handles both.

Helium cost $0.58 on OpenRouter (Google Cloud route). The Flash-Lite runs used
Google's free tier (`VIA=google`), which allows 20 Helium requests a day.
Flash-Lite costs are worked out from list prices.

## On free credit: Sarvam, and Claude (2026-12-21)

**Verdict: DeepSeek V4.1 Flash on Sarvam, thinking off. Live the same day.**

Same nine prompts. Sarvam's ₹100,000 credit came from YC. Static is the share of
arrows between two files that the repository's own references connect.

|                                    | Usable | Median / worst | Core modules | Static | A diagram |
| ---------------------------------- | ------ | -------------- | ------------ | ------ | --------- |
| DeepSeek V4.1 Flash 1214, no think | 27/27  | 6.5 / 7.8 s    | 84 to 86/90  | 86%    | ₹0.39     |
| DeepSeek V4.1 Flash 1017, no think | 27/27  | 6.2 / 10.3 s   | 87/90        | 77%    | ₹0.36     |
| GLM-5.3 Flash, told to be brief    | 25/27  | 7.8 / 15.1 s   | 77/90        | 80%    | ₹0.33     |
| GLM-5.3                            | 9/9    | 15.5 s         | 79/90        | 82%    | ₹3.04     |
| Gemma 4 31B                        | 9/9    | 5.8 s          | 52/90        | 84%    | ₹0.74     |
| Sarvam 105B                        | 7/9    | 4.4 s          | 53/70        | 85%    | ₹0.23     |
| GPT-6 Luna                         | 9/9    | about 10 s     | 77/90        | 80%    | $0.0022   |
| Claude Opus 5.6, low effort        | 8/9    | 32.6 / 54.4 s  | 81/90        | 90%    | $0.17     |
| Claude Sonnet 5.6, low effort      | 9/9    | 26.2 / 31.9 s  | 79/90        | 89%    | $0.10     |

- Blind review (`audit.ts`, 6 of the 9 repositories): Opus 94% of arrows supported
  and 1% contradicted, Sonnet 89% and 3%, DeepSeek 81% and 10%, Luna 80% and 11%.
  An earlier review put DeepSeek at 88% and 5%, GLM at 85% and 9%, Luna at 86%
  and 8%: only compare numbers from one review.
- Opus's ninth diagram (React) never ran: the script's time limit came first.
- Sarvam takes `reasoning_effort: "none"`. Sending `null` leaves DeepSeek
  thinking until it runs out of tokens.
- `run.ts` uses the long prompt and format of commit `ce436035`. It does not run
  on later code: `experiments/diagram-compact` replaced it.
