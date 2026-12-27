# Diagrams on the gaming PC's RTX 5080 (2026-12-21)

**Verdict: fast enough to serve, slightly behind DeepSeek on quality, and only while nothing else needs that PC.**
Qwen4 35B at 2.50 bits (florian862-art STQ v3) on Basalt 0.10.0 draws a diagram in 2.5 s, first words at
0.6 s, for free. Not in production.

## The new short format (`experiments/diagram-compact`), nine fresh repositories, three diagrams each

|                                      | This PC     | DeepSeek V4.1 Flash | GPT-6 Luna   |
| ------------------------------------ | ----------- | ------------------- | ------------ |
| Whole diagram, median / worst        | 2.5 / 3.1 s | 3.0 s median        | 6.5 s median |
| First words                          | 0.6 s       | 0.4 s               | 3.3 s        |
| Usable                               | 27/27       | 27/27               | 26/27        |
| Core modules shown                   | 65%         | 71%                 | 57%          |
| Arrows a reference backs             | 74%         | 67%                 | 78%          |
| Blind review: supported (27 reviews) | 68%         | 70%                 | 70%          |
| Blind review: contradicted           | 14%         | 10%                 | 8%           |

- Arriving together: three are all done in 4.6 s, four in about 6 s (first words at 2 s), twelve in 16 s.
- All 30 repositories: 59 of 60 usable. The miss was an arrow to a box that doesn't exist (p-limit).
- Card 14.7 to 15.2 GB of 16.3 with the desktop, 230 W mean, 289 W peak, 66 °C. It takes about 6 GB of RAM.
- At a 250 W limit it is just as fast. The limit is back at 360 W.
- 60 diagrams in a row: free RAM did not drift.

## Run it

    powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\ahmed\tools\diagram-gpu\start-diagrams.ps1

`stop-diagrams.ps1` gives everything back. Ready in about 11 s on 127.0.0.1:8899, nothing starts by itself.
Test through a tunnel: `ssh -N -L 18899:127.0.0.1:8899 gaming-pc`, then
`BENCH=<checkout with diagram-compact> bun --conditions=react-server experiments/diagram-local/compact.ts <name> 3 fresh 1`.

A request needs `reasoning_effort: "none"`, temperature 0.7, top_p 0.8, top_k 20, and `grammar` set to `GRAMMAR`
from `compact.ts` in place of `response_format`. Basalt takes the site's JSON schema but does not hold the answer
to its item limits and line patterns: 2 of 45 answers broke them. With the grammar none did.

## Every setup that mattered

The old long format: about 15,000 tokens in, 2,000 out, nine repositories, always a cold prompt.

| Setup                               | Median / worst  | First words | Four at once, all done | Core    | Backed  | Judge: supported |
| ----------------------------------- | --------------- | ----------- | ---------------------- | ------- | ------- | ---------------- |
| GPT-6 Luna                          | about 10 s      | 2.6 s       |                        | 87%     | 80%     | 82.4%            |
| DeepSeek V4.1 Flash (one sample)    | 6.5 / 7.8 s     | 0.5 s       |                        | 96%     | 82%     | 83.5%            |
| llama.cpp, unsloth UD-IQ2_XXS       | 12.9 / 18.6 s   | 3.9 s       |                        | 88%     | 86%     |                  |
| Basalt, STQ 2.00 bits               | 5.6 / 6.9 s     | 2.0 s       | 18 s                   | 89%     | 85%     | 82.3%            |
| **Basalt, STQ 2.50 bits**           | **6.0 / 7.7 s** | **2.0 s**   | **17 s**               | **87%** | **85%** | **85.0%**        |
| Basalt, STQ 2.75 bits               | 8.8 / 13.8 s    | 2.3 s       |                        | 88%     | 89%     | 83.9%            |
| Basalt, STQ 3.00 bits (one sample)  | 9.5 / 12.3 s    | 3.6 s       |                        | 89%     | 89%     |                  |
| Basalt, official NVFP4 (one sample) | 11.0 / 14.2 s   | 2.4 s       | stopped, RAM           | 91%     | 85%     |                  |

The new format:

| Setup             | Median       | Nine diagrams, four at a time | Core    | Backed  |
| ----------------- | ------------ | ----------------------------- | ------- | ------- |
| **STQ 2.50 bits** | **2.5 s**    | **12.6 to 13.4 s**            | **65%** | **74%** |
| STQ 2.75 bits     | 2.6 to 2.9 s | 16 to 18 s                    | 59%     | 74%     |
| STQ 2.00 bits     | 2.5 s        | 12.6 s                        | 60%     | 74%     |

## What decides it

- **Every expert has to sit on the card.** 2 to 7% of lookups going to the CPU halves the speed. 2.50 bits is the
  largest pack that fits beside the desktop.
- A finished request keeps its memory unless told otherwise (`--conversation-idle-seconds 1`), which pushed
  experts off the card. The default 4 GB checkpoint pool did the same to RAM.
- `--prompt-cache-root 512` reads the shared instructions once: more than half of a short prompt.

## Ruled out

- **llama.cpp**: reads 3,900 tokens a second whatever the batch size, and mapping the model took free RAM to 3.9 GB.
- **Bigger packs** (NVFP4, 3.00, 2.75; 4.00 was not run): they spill. On the new format 2.75 did not score higher
  either, so the model is the limit, not the compression.
- **MTP drafts**: about a quarter slower. DFlash 2, other draft lengths and prompt lookup settings: within noise.
- **Thinking**: first words at 16 s and 7 of 9 answers cut off at 5,000 tokens.
- **Self-check**: it finds Luna's wrong arrows (89% to 93% supported) and none of its own.
- **Best of several**: two changes nothing; three adds 4 points of core modules for 4.8 s instead of 2.5.
- **Temperature 0 or 0.3**: no faster, no better in the review.
- **Muse Glimmer 1.5**: its small pack needs an unreleased Basalt. The full one does not fit.
- **Not run, judged from published numbers**: Strata (a third of Basalt's reading speed on a 5080, and its 2-bit pack
  is further from the original), EXL3 v2 16GB (needs more than the 13 GB free), integer (IQ) packs in Basalt (a third
  slower to write), Swift (tuned for thinking, no small pack), Nemotron Cascade 3 (no Basalt support), Linux in WSL
  (faster on paper, but it shares memory with the claude hub).

## What production has to watch

- **RAM.** `bun run gate` runs in WSL on this PC and took free RAM from 11 GB to under 4 GB within seconds with the
  model loaded. `guard-diagrams.ps1` stops the engine below 6 GB free or when a game opens, writes why to
  `logs\guard.log`, and never starts it again. Its game list is by folder and name, so a new launcher needs adding.
- **Games were not tested**: none was opened. The engine holds 13.6 GB of the card, so a game needs it stopped first.
- **No queue limit of its own**: twelve at once were all accepted. The site should send the fifth to DeepSeek.
- Other jobs on the card (renders) share it. Windows also counts its video memory against the page file.
- Someone leaving mid-answer frees the engine at once.
- Basalt is ten weeks old and one project. Open reports to know: RAM drifting down over long sessions on Windows
  (#3901, not seen here in 60 diagrams) and stray foreign words on NVFP4 packs (#1638, not seen).

## Files

`start-`, `stop-`, `guard-diagrams.ps1` are the copies on the PC. `compact.ts` runs the new format, `drop.ts` tests
people leaving and twelve at once, `bestof.ts` and `selfcheck.ts` are the two ideas that failed, `judge.sh`, `quality.py`
and `evidence.py` score the old format. `serve.ps1` started llama.cpp, which is gone from the PC.
Pack SHA-256: `2b43b76944a5e5f2f2403db5a8868b5981d1a39c7733f8aa27f47525dae49d87`.
