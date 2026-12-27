# A map of the whole repository (2026-12-21)

**Verdict: shipped.** The repository is read whole in one download, turned into a
numbered map of who uses whom, drawn without thinking, and every arrow is checked
against the code. A diagram takes about 40% fewer tokens and half the model time, and
more of its arrows are right.

16 repositories people had just drawn on the site (`live` in
`../diagram-compact/split.json`), never used for tuning. An independent agent
listed their core modules before anything was drawn. Two diagrams each; the review
is blind and sees old and new together (GLM-5.3 Flash, one diagram each):

|                           | Luna before | Luna after  | DeepSeek before | DeepSeek after |
| ------------------------- | ----------- | ----------- | --------------- | -------------- |
| Tokens in / out           | 2,873 / 954 | 1,760 / 590 | 3,247 / 814     | 2,116 / 569    |
| First words               | 3.7 s       | 0.3 s       | 0.4 s           | 0.3 s          |
| Whole answer, median      | 7.6 s       | 4.1 s       | 2.8 s           | 2.3 s          |
| Cost                      | $0.0008     | $0.0005     | ₹0.064          | ₹0.047         |
| Usable                    | 31/32       | 32/32       | 32/32           | 32/32          |
| Review: arrows right      | 73.0%       | 79.7%       | 73.2%           | 83.1%          |
| Review: arrows wrong      | 12.7%       | 10.5%       | 13.1%           | 7.0%           |
| Right arrows in a diagram | 14.4        | 23.3        | 20.3            | 23.0           |
| Core modules shown        | 79%         | 76%         | 80%             | 79%            |

The larger repositories used while tuning (`held` / `fresh`): Luna's core modules
went from 75% / 63% to 81% / 73%. The 19 small ones: 76 of 76 usable, 2.3 s
instead of 3.8 with Luna, 11 right arrows instead of 9, as many wrong (2.6% in one
review, 6.1% against 2.1% in another).

## What did it

- **One download instead of 28 files.** GitHub's archive host sends a whole
  repository in about 0.3 s to a Cloudflare Worker, 0.45 s to one in Mumbai. 51 of 60
  recently drawn repositories arrived whole within 4 s; the rest use what arrived.
  Unpacking and mapping took 0.08 s of CPU at the median, 1.6 s at most.
- **Importance from the code, not from names.** `ranking.py`: the best 20 files by
  name held 47% of the core modules, by size and use 67% (59% and 66% on the 16
  new ones). A name says little; size says most.
- **Links to the file that declares what is used**, past packages, folders and
  re-exporting modules. A Go import only names a folder.
- **Numbers instead of paths.** Named by their endings, two nodes called
  `controller.go` could both point at the wrong one.
- **No thinking.** On the old prompt Luna without thinking showed 53% of the core
  modules instead of 63%. With the map it shows more than it did with thinking.
- **Arrows listed under their caller**, "4 > 7 prices cart; 9 saves order": those the
  code backs went from 80% to 92%.
- **Code chooses the arrows.** A reviewer found 1% of the arrows wrong where the
  caller's file uses the other one, 22% where only the other uses the caller, 12%
  where neither does. The last two are dropped unless a part would hang loose.
  Diagrams had 3.6 loose boxes each, now 0.5.

## Did not work

- "Look at line a before you write a > b": no better, longer.
- Asking that every arrow lead on from the start: less connected, not more.
- A 2,400 character map: 100 tokens fewer, 7 points fewer core modules on `fresh`.
- Turning a backwards arrow around: right as often as before, 61% to 56%.
- Links from any unique name: Ruby's own `Process` "used" the file that reopens it.

## Limits

- Core modules on the new 16 did not improve: those are mostly small enough that 28
  files were nearly all of them. The gain there is in the arrows.
- The judge is a small model and two of its reviews differ by up to 4 points.
- "Backed" in `score.ts` uses the same links as the code that picks arrows, so it
  flatters the new version. The review does not.
- An author can keep files out of GitHub's archives (`export-ignore`); those are
  usually tests and CI, and are then missing from the diagram too.

## Run it

The bench is `../diagram-compact` (`prompts.ts`, `run.ts`, `score.ts`, `judge.ts`,
`small.ts`, `hostile.ts`); its other scripts read the format before this one and run
at commit `2d9efe2f`. Add `+none` or `+low` to Luna's name for its effort.

```bash
bun --conditions=react-server experiments/diagram-map/map.ts frp        # one repository's map
bun --conditions=react-server experiments/diagram-map/map.ts            # core modules named, all of them
python3 experiments/diagram-map/tally.py <judge name>                   # a review, added up
python3 experiments/diagram-map/kinds.py <judge name> <arm>             # verdicts by what the code says
bun --conditions=react-server experiments/diagram-map/strength.ts <judge name>   # verdicts by link, no model
```

Cost: about ₹60 of the Sarvam credit and $0.30 of OpenAI tokens, most of them free.
