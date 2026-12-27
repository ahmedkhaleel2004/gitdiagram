# A backup for GPT-6 Luna, paid from AWS credits (2026-12-21)

**Verdict: Qwen3 Coder 480B on Amazon Bedrock is good enough to keep diagrams
running when OpenAI's credit is gone, not good enough to replace Luna.**

AWS refuses this account every OpenAI GPT model (GPT-6 Luna included), the
newer Claude models, Grok, GLM 5.3 and 5.4. These are the ones it does allow, on
the nine prompts saved by `experiments/diagram-savant`, one diagram each.

|                                          | GPT-6 Luna (production) | Qwen3 Coder 480B, with a reminder to cover the repository | gpt-oss-120b, low effort |
| ---------------------------------------- | ----------------------- | --------------------------------------------------------- | ------------------------ |
| Diagrams that needed no second call      | 9/9                     | 9/9                                                       | 16/18                    |
| Arrows backed by the code (blind review) | 177/217 (82%)           | 173/224 (77%)                                             | 140/177 (79%)            |
| Arrows the code contradicts              | 25                      | 28                                                        | 26                       |
| Core modules shown (5 repositories)      | 77/90                   | 72/90                                                     | 52/90                    |
| Whole diagram, median                    | about 10 s              | 24 s                                                      | about 9 s                |
| Cost of a diagram                        | $0.0022                 | about $0.011                                              | about $0.004             |

- The Qwen runs went nine at a time. One alone through the site took 11 s.
- Without the reminder Qwen drew 7 to 22 parts; with it, 9 to 25.
- gpt-oss draws half as many parts as Luna. Told to draw more, 1 of 9 broke the
  schema and 2 needed a repair; at medium effort it took 12 to 50 s. It also
  ignores `response_format` on Bedrock, so it is told the schema in the prompt.
- GLM 4.7 took 34 s with the reminder. Nemotron Super drew thin diagrams.
  DeepSeek 3.2, Qwen3 Coder Next and Qwen3 235B took over 50 s on Flask.
- At about 4,200 calls a day Qwen would use roughly $45 of credit a day.

The blind review is `diagram-savant/audit.ts` with `AUDIT_TAG=.bedrock`, on
graphs copied into that experiment's `out/runs/`.

`BEDROCK_TOKEN=... NUDGE=1 LABEL=qwen480-nudge bun --conditions=react-server experiments/diagram-bedrock/run.ts 1 all qwen.qwen3-coder-480b-a35b-instruct`
