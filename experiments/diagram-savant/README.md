# Savant 1.5 vs GPT-6 Luna for GitDiagram

Keep Luna for interactive use. In the seven matched runs, Savant took a median
of 95 seconds to show the first words. GitDiagram retries a slow request at
18 seconds. The experiment let both models finish.

## Results on December 21, 2026

Each row uses the first Luna sample and the 32k Savant sample for the same
snapshot, system prompt, repository excerpts and graph schema. Both used low
reasoning. Luna used the project's OpenAI path and returned the default service
tier. Savant used OpenRouter. Six of seven Savant diagrams took over 18 seconds.

| On the same seven repos                                     | GPT-6 Luna | Savant 1.5 |
| ----------------------------------------------------------- | ---------: | ---------: |
| Median time to first explanation                            |      2.9 s |     94.6 s |
| Median time to completion                                   |     10.1 s |    109.3 s |
| Arrows supported by the blind review                        |    137/168 |    222/249 |
| Arrows contradicted by the review                           |         15 |         12 |
| Internal arrows with a static reference in either direction |    109/140 |    177/222 |
| Billed or estimated cost for seven diagrams                 |    $0.0167 |    $0.0309 |

Savant had a higher fraction of supported arrows on six of seven repos. It
used 121,414 output tokens, including 99,608 reasoning tokens. Nearly every
input token was cached after the 16k pilot. Prices include the launch discount.

On the five repos with all three diagrams, Savant with normal excerpts scored
167/177 supported arrows. With all eligible source files it scored 164/174.
Both round to 94%. Source selection excluded tests, generated code, sensitive
paths and files over 512,000 bytes. No change to production.

## Limits

- Luna completed 27/27 runs across the nine repos. The 16k Savant pilot only
  completed p-limit. The other eight exhausted the shared reasoning and output
  budget. The 32k run finished on seven repos. AgentBridge and tRPC were
  interrupted. Incomplete runs have no speed or quality score.
- React's full input exceeded the 8 MB request limit. A packages-only probe
  ran out of output tokens. The full AgentBridge graph had duplicate nodes
  and zero edges when its repair was interrupted. The full Django call was
  interrupted. The full tRPC response ran out of tokens after 201 seconds. No interrupted paid request was repeated.
- One sample per matched repo is directional. Edge counts weight dense graphs
  more heavily. An automated review can miss evidence. In particular the judge
  saw excerpts on React and Django. Static references can include type imports
  and cannot establish that a call happens in the stated direction.
- The original per-edge snippet review missed verified HTTPX calls. The results
  above use audit.ts, which mixes both models' claims and gives Muse Ember
  the same source for all claims. The second review found all four HTTPX
  connections checked by hand.

OpenRouter charged $0.2690 across the trials, including the two interrupted AgentBridge requests. Luna used about $0.04 of the OpenAI grant. The judge used free credits.

## Local artifacts

prepare.ts verifies source snapshots against GitHub. run.ts saves each prompt,
response, validation result, graph and timing under the ignored out/ directory.
The savant and extended variants use 16k and 32k tokens respectively. The full
variant uses 32k and includes all eligible files. gateway.ts keeps a SQLite
ledger for this run. The local cap does not give permission for future spend.

To recalculate the results offline from saved runs, from this directory run
`bun --conditions=react-server score.ts luna extended full`, then
`python3 report.py` and `python3 summarize.py`.
