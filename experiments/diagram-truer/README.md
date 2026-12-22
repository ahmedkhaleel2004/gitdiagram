# Truer diagrams (2026-12-22)

**Verdict: ship it, for every repository with eight or more code files.** On 25
repositories nobody had read a finding about, whole diagrams were compared blind
(GPT-6.2 Sol as the project's maintainer):

|                         | Luna, wins to losses | DeepSeek, wins to losses |
| ----------------------- | -------------------- | ------------------------ |
| 13 over 8 MB of source  | 11 to 2              | 10 to 3                  |
| 12 that were read whole | 7 to 5               | 8 to 4                   |

| Mean of 10, before to after | Truth      | Choice of parts | Clarity    |
| --------------------------- | ---------- | --------------- | ---------- |
| Luna, large                 | 4.1 to 5.2 | 3.2 to 6.0      | 3.1 to 5.5 |
| Luna, small                 | 5.4 to 5.8 | 5.2 to 5.6      | 4.2 to 5.8 |
| DeepSeek, large             | 4.3 to 5.2 | 4.3 to 5.8      | 3.7 to 5.5 |
| DeepSeek, small             | 5.8 to 5.4 | 5.5 to 5.8      | 4.8 to 6.3 |

The first round, before the last rule (a part keeps an arrow that follows the data when
it has no other), said 12 to 1, 7 to 5, 10 to 3 and 6 to 6: 47 of 50 verdicts the same.

## Boxes that open a file

The version above drew many boxes for a folder. A box shows its file's name, Dive opens it on
that file, Flows and pull requests mark boxes by file, so that costs the reader something.
The judge saw every box's path in full, but was never told that files matter.

Share of boxes that open a file / a folder / neither (a person, a service):

|                         | Live        | The version above | Final       | Final, files a diagram (live) |
| ----------------------- | ----------- | ----------------- | ----------- | ----------------------------- |
| Luna, 13 large          | 71 / 22 / 6 | 15 / 77 / 8       | 31 / 62 / 7 | 6.8 (15.5)                    |
| DeepSeek, 13 large      | 67 / 24 / 8 | 10 / 82 / 7       | 36 / 57 / 8 | 7.4                           |
| Luna, 19 tuned on       | 70 / 21 / 9 | 26 / 65 / 9       | 52 / 41 / 6 | 13.2                          |
| DeepSeek, 19 tuned on   | 72 / 20 / 8 | 29 / 66 / 5       | 56 / 39 / 5 | 12.9                          |
| Luna, 12 read whole     | 91 / 1 / 8  | 87 / 5 / 8        | 91 / 4 / 5  | 20.8                          |
| DeepSeek, 12 read whole | 91 / 1 / 8  | 87 / 4 / 8        | 88 / 5 / 7  | 15.6                          |
| Under eight code files  | unchanged   | unchanged         | unchanged   |                               |

Two ways to get files back, both compared blind with live:

|                                               | Files, large | Luna, large | DeepSeek, large |
| --------------------------------------------- | ------------ | ----------- | --------------- |
| The map names a folder's file, model picks it | 69%          | 9 to 4      | **4 to 9**      |
| The model draws folders, code opens the file  | 31 to 36%    | **12 to 1** | **10 to 3**     |

The first (`e4d8f60c`) has today's share of files and loses the win: the map has 33 lines
instead of 44, and the model names a part after an odd file. The second is the final one.
Means, Luna: truth 4.2 to 5.2, choice of parts 3.2 to 6.2, clarity 3.2 to 5.4. DeepSeek: 4.5
to 5.2, 4.2 to 6.0, 3.7 to 5.8. The 12 that were read whole have the prompts of the
comparison above, byte for byte, so its 7 to 5 and 8 to 4 stand and were not paid for again.
After this comparison one last rule changed one line on four of the 13 maps.

Most of the files opened are the right one (`kubelet.go`, `rendering_server.cpp`, `sync.clj`).
A few are not: `getStorybookData.ts` for the Storybook CLI, a routes file for Metabase's SQL
editor.

Also new: generated files, register masks and tables are not named on the map
(`repository-shape.ts`), and a tree that repeats another gets one line without a star
(this repository's `legacy/src` had 10 of 31).

Kubernetes, one of the six drawn for the pictures, is no clear gain: it has the kubelet, the scheduler
and the API server by name, but 17 arrows where live has 28, and its controllers stand apart.

Asking the model to name the file itself ("4/checkout.ts | Checkout") did nothing: one box
in 38 diagrams.

## Speed

By turns, a moment apart, 33 pairs each:

|                              | Luna before | Luna after  | DeepSeek before | DeepSeek after |
| ---------------------------- | ----------- | ----------- | --------------- | -------------- |
| Tokens in / out, median      | 1,830 / 508 | 1,794 / 464 | 2,185 / 526     | 2,216 / 452 \* |
| Whole answer, median         | 4.00 s      | 3.95 s      | 2.93 s          | 2.66 s \*      |
| Difference in a pair, median |             | -0.18 s     |                 | -0.21 s \*     |

\* with the wording before the last one, which wrote a little more.

Under eight code files nothing changes: prompt, map and arrow rules are the ones that
were live. 17 of 17 prompts are byte for byte the same, 0 of 34 saved answers draw
differently. The new version drew those 19 test repositories worse, 13 to 6.

## The pieces, each alone against live

64 known repositories, scored on their maps without a model:

|                                      | Large (19): core modules read | on the map | starred | lines that say what a part uses | Read whole (45): on the map | starred |
| ------------------------------------ | ----------------------------- | ---------- | ------- | ------------------------------- | --------------------------- | ------- |
| Live                                 | 61%                           | 80%        | 34%     | 47%                             | 90%                         | 65%     |
| (a) the files wanted, in one request | 78%                           | 80%        | 37%     | 56%                             | the same files              |         |
| (b) places shared out from the root  | 61%                           | 85%        | 73%     | 48%                             | 93%                         | 78%     |
| (c) packages by their manifests      | 64%                           | 79%        | 34%     | 54%                             | 90%                         | 65%     |
| (a) and (b)                          | 78%                           | 85%        | 73%     | 63%                             |                             |         |
| all three                            | 82%                           | 85%        | 73%     | 79%                             | 93%                         | 79%     |

- (d) the name shown with a link was not measured alone: it needs a model. `beginWork` instead
  of `resetHooksOnUnwind` is judged with the rest.
- (e) the arrow rules alone, on live's saved answers and an earlier review's verdicts: read
  whole, right 86.0% to 86.5% and wrong 4.3% to 2.8% (Luna), 85.8% to 86.2% and 4.0% to 3.5%
  (DeepSeek); large, 78.3% to 77.8% and 78.5% to 80.2%. A reader gets to 7 to 11 points more of
  a large diagram by its arrows. It costs up to five points of core modules.

(b) does most. (a) alone puts the right files in memory and few of them on the map.

## What it does now

- **Git hands over exactly the files wanted** (`repository-pack.ts`): 2,900 files in 0.5 s,
  where the archive of VS Code takes 11 s and starts with its extensions. A repository that fits
  gets all its files.
- **Every folder gets its share of the map**, by the weight of what is in it, and hands it on.
- **What at least half of the other parts use is common ground.** Kubernetes' API machinery
  (79%), React's shared (57%) and Django's utils (96%) are on no line of the map, and get two
  arrows at most.
- **A line lists what few others use first**: the kubelet's own parts, not the client library.
- **A small program beside a large one is starred**: Immich's machine learning.
- **The answer has room for the arrows that fit.** Luna wrote 34 to 45 and 28 were drawn. The
  wording does it; the format only makes sure.
- **An arrow the code adds itself says "uses"**, unless the function's name is about the part.

## Did not work

- One version for everyone: tiny repositories got worse.
- A limit in the answer's format alone: no faster than without it.
- One or two arrows a caller and 20 parts: 0.33 s faster than live, and thin. Kubernetes' kubelet
  lost its informers.
- Dropping every arrow the code shows the other way around: 27 starred parts of 34 diagrams went
  with them, Kubernetes' scheduler among them.

## Reading GitHub

Median of the 13 large unread repositories: 2.9 s before, 2.4 s after, though the new version
asked first, with nothing cached. The 12 small ones: 0.34 s and 0.35 s.

## Memory, in workerd

Against `main` with its own fix of the same day. The most the process grows by, garbage
included, and the smallest heap a run finishes in (measured before that fix):

|                                          | Before | After  | Smallest heap, before and after |
| ---------------------------------------- | ------ | ------ | ------------------------------- |
| Koel                                     | 55 MB  | 69 MB  | under 24 MB                     |
| VS Code                                  | 187 MB | 188 MB | 32 to 40 MB                     |
| Next.js                                  | 194 MB | 213 MB | 48 to 56 MB                     |
| Kubernetes                               | 168 MB | 167 MB | under 32 MB                     |
| VS Code, Next.js, Kubernetes, heap 64 MB | 156 MB | 143 MB |                                 |

The growth is the whole process with garbage nobody has collected, not what an isolate is
stopped at. Koel reads 1,745 files instead of 1,164: its front end counts now.

## Limits

- The 25 repositories were compared twice. Between the rounds one rule changed, because of
  Kubernetes, which is not one of them.
- React's diagram has its Fizz renderer back and this time no compiler: a run still leaves out a
  starred part now and then.
- One diagram each, one judge. It has a taste for a path that reads from start to end.
- Stokka, placement-ai and company-wise-projects lose with both models: small apps where today's
  map already lists every file.
- Arrow by arrow the version before was reviewed (below), this one only as whole diagrams.

## Run it

```bash
B="bun --conditions=react-server experiments/diagram-truer"
bun --env-file=<.env> --conditions=react-server experiments/diagram-truer/read.ts new tune   # read once, live
$B/pieces.ts new large                         # maps scored without a model (CODE=<checkout>: older code)
$B/prompts.ts p1 new tune                      # what would be asked
$B/draw.ts p1 tune luna                        # paid: about $0.0004 a diagram
$B/score.ts p1@luna tune                       # core modules, loose boxes, tokens
$B/formats.ts uo,um turns                      # paid: two versions by turns, timed
$B/prefer.ts name tune old@luna p1@luna        # paid: about $0.005 a repository
python3 experiments/diagram-truer/split.py name --why
python3 experiments/diagram-truer/files.py large p1@luna  # boxes that open a file
experiments/diagram-truer/replay.sh p1 p2 tune # saved answers, new arrow rules, free
GITHUB_TOKEN=... bun experiments/diagram-truer/memory.mjs . koel/koel 0,40
```

Test calls: $1.995 for the first round, $0.95 for the second, about $0.58 for the files, at list price.

---

# The first version, not shipped

**Verdict: better, most of all for large repositories, but not at the arrows.** More
of what matters is shown, no box is left loose, and very large repositories are
finally read. An arrow is right as often as before, about 84%. GPT-6 Luna takes
about half a second to a second longer to write its fuller answer.

35 repositories never used for tuning: 19 well-known ones (`test`) and 16 people had just
drawn on the site (`recent`), in `sets.json`. Six more were named in the brief (`named`:
React, Next.js, Supabase, VS Code, Kubernetes, FastAPI) and were tuned on. Both
versions read them from GitHub as production does. One diagram each.

|                                        | Luna before | Luna after  | DeepSeek before | DeepSeek after |
| -------------------------------------- | ----------- | ----------- | --------------- | -------------- |
| Core modules shown, `test`             | 66%         | 73%         | 68%             | 73%            |
| Core modules shown, `recent`           | 80%         | 83%         | 79%             | 80%            |
| Core modules shown, `named` (tuned on) | 48%         | 78%         | 64%             | 75%            |
| Loose boxes in a diagram, all 41       | 0.6         | 0           | 1.0             | 0              |
| Parts reached by arrows from the start | 44%         | 54%         | 48%             | 50%            |
| Review: arrows right (28 repositories) | 83.7%       | 83.8%       | 84.5%           | 83.8%          |
| Review: arrows wrong                   | 5.7%        | 6.5%        | 5.3%            | 5.9%           |
| Tokens in / out, all 41                | 1,809 / 501 | 1,961 / 587 | 2,165 / 506     | 2,312 / 492    |
| First words, median                    | 0.35 s      | 0.32 s      | 0.38 s          | 0.39 s         |
| Whole answer, median                   | 3.6 s       | 4.5 s       | 2.5 s           | 2.6 s          |

A blind comparison of whole Luna diagrams (GPT-6.2 Sol as the project's maintainer, all
35): 22 better, 13 worse. Truth 5.1 to 5.4 of 10, choice of parts 4.9 to 5.7, clarity 4.3
to 4.9. It saw the version before the last changes to
how arrows are chosen and packages are found: the $2 for tests was spent.

Reading GitHub, median of `test`: 2.25 s before, 1.72 s after. Core modules with a file
read: Next.js 5 to 12 of 18, VS Code 4 to 15 of 18, Supabase 3 to 9 of 16, Grafana 10 to
17 of 18. Unpacking and memory cost the same; the map 40% less to 40% more CPU.

## What did it

- **Git hands over exactly the files wanted** (`repository-pack.ts`). An archive of VS
  Code takes 11 s and comes in alphabetical order, so production drew its extensions.
  One git request brings the 900 files most worth reading in 0.3 to 1 s, 2 s when GitHub
  has not been asked before.
- **Places on the map are shared out from the root down** (`sharePlaces`), not taken from
  one ranking. React's compiler had a third of the lines and Next.js's bundled
  copies of webpack most of them. Core modules starred on the `named` maps: 30% to 76%.
- **Packages by the names their manifests give**: `react-reconciler/src/...`, `k8s.io/api`,
  `gpui`. Known links: Kubernetes 1,531 to 6,253, Supabase 1,066 to 2,568. The manifests
  are read before anything else, or a large workspace has no links at all.
- **The name shown with a link says what is done** (`renderWithHooks`, not
  `resetHooksOnUnwind`). The old choice favored rare names, and the model turned them
  into labels: "resets hooks", "checks compiler errors".
- **No arrow without a reason.** A backwards one is dropped. One the code neither shows nor
  denies is dashed, at most four besides the only arrow of a part. Two end programs that never
  import each other may talk over the wire: that rule brought eShop's storefront its API calls.
- **Arrows that lead come first.** Luna writes about 45 and 28 fit. Those that take the
  reader from the start to another part are kept before the rest.

## Did not work

- "Write the backbone first, without a gap" in the prompt: 6 better, 8 worse, and fewer
  core modules.
- Letting the code add the arrows a path lacks: 6 better, 7 worse. Its labels are
  function names ("creates boolean field").
- Naming every link on the map: more labels that parrot a function.
- Trusting "separate packages talk over the wire" for libraries too: 60% right, 13 to 18%
  wrong, mostly crates of one Rust workspace.
- Choosing the files to read with a spread over folders: no more core modules than by
  name and size.

## Got worse

- Luna writes 17% more tokens, about 0.6 s of the 0.9 s; the rest is the day's speed.
- The 19 small repositories get 9.7 arrows instead of 12.4 with Luna: "links home" next to
  "links to projects" is now one arrow. All 38 answers are usable. They were drawn before the
  final prompt and read again with the final code.
- Immich loses its machine learning group, React its HTML server renderer, and
  Kubernetes sends eight arrows into one helper library.
- 13 of 35 diagrams were better before, among them Ollama, Zed, Appwrite and aaPanel.

## Limits

- The last fixes (libraries must be imported, manifests first, Go and Deno packages) came from
  reading the wrong arrows of `test` and `recent`. The blind comparison is from before that;
  the final numbers of those two sets are not fully unseen.
- No box is loose because the code now leaves out one that nothing joins, about one a diagram.
- The judge of arrows is GLM-5.3 Flash. It sees the lines where the two ends name each
  other, not whole files. Its first form, with 60 arrows and all files in one question,
  slipped by a line; its numbers were thrown away.
- 31 arrows of the last version (2%) were not reviewed, and seven repositories are left
  out of that row.
- GPT-6.2 Sol listed the core modules from folder names before anything was drawn.
