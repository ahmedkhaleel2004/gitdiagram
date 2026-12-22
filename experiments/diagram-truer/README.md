# Truer diagrams (2026-12-22)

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

## Run it

```bash
B="bun --conditions=react-server experiments/diagram-truer"
$B/prompts.ts new tune                         # what would be asked (CODE=<checkout>: by older code)
$B/draw.ts new tune luna                       # paid: about $0.0005 a diagram
$B/score.ts new@luna tune --repos              # core modules, loose boxes, tokens
$B/judge.ts r1 tune old@luna new@luna          # paid: about ₹0.5 a repository
$B/prefer.ts p1 tune old@luna new@luna         # paid: about $0.005 a repository
$B/live.ts named                               # reads GitHub, clock running (--env-file)
experiments/diagram-truer/replay.sh new new2 tune   # saved answers, new arrow rules, free
python3 experiments/diagram-truer/show.py new@luna react
```

Test calls cost $1.995 at list price. The repositories are downloaded with
`checkout` in `../diagram-savant/repos.ts`.
