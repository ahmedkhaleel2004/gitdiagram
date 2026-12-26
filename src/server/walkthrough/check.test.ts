import { describe, expect, it } from "vitest";
import { checkAnswer, tooLittle, withoutStrays, type Shown } from "./check";
import type { Answer } from "./prompts";

const whole = [
  "import { queue } from './queue';",
  "export function enqueue(job) {",
  "  return queue.push(job);",
  "}",
  "function hidden() {}",
].join("\n");
const source: Shown = {
  files: [
    {
      path: "src/jobs.ts",
      whole,
      // The model never saw the last line.
      shown: whole.split("\n").slice(0, 4).join("\n"),
    },
  ],
  readme: "Runs jobs with BullMQ.",
};
const claim = (changes: Partial<Answer["flow"][number]> = {}) => ({
  title: "Queue the job",
  text: "The call to `enqueue` puts the job on a queue.",
  at: [{ file: 1, name: "enqueue" }],
  ...changes,
});
const answer = (flow: Answer["flow"]): Answer => ({
  opening: [
    {
      text: "Jobs go through one queue.",
      at: [{ file: 1, name: "enqueue" }],
    },
  ],
  flowTitle: "From a call to a finished job:",
  flow,
  parts: [],
  start: [],
});

describe("checkAnswer", () => {
  it("links a claim to the line that defines what it cites", () => {
    const { draft, dropped } = checkAnswer(answer([claim()]), source);
    expect(draft.flowTitle).toBe("From a call to a finished job");
    expect(draft.flow).toEqual([
      {
        title: "Queue the job",
        text: "The call to `enqueue` puts the job on a queue.",
        at: [{ path: "src/jobs.ts", name: "enqueue", line: 2 }],
      },
    ]);
    expect(dropped).toEqual([]);
  });

  it.each([
    ["a place that is not there", { at: [{ file: 1, name: "dequeue" }] }],
    ["a file that was not given", { at: [{ file: 2, name: "enqueue" }] }],
    ["a line the model was not shown", { at: [{ file: 1, name: "hidden" }] }],
    ["no place", { at: [] }],
    ["code nobody wrote", { text: "Calls `retryForever` on failure." }],
    ["talk about the reading", { text: "The excerpt omits the retry." }],
    ["nothing", { text: "  " }],
    ["one endless sentence", { text: `It ${"runs and ".repeat(30)}stops.` }],
  ])("drops a claim with %s", (_, changes) => {
    const { draft, dropped } = checkAnswer(answer([claim(changes)]), source);
    expect(draft.flow).toEqual([]);
    expect(dropped).toHaveLength(1);
  });

  it("keeps the first sentence of a long text", () => {
    const first = "The call puts the job on a queue.";
    const { draft } = checkAnswer(
      answer([claim({ text: `${first} ${"It waits there. ".repeat(20)}` })]),
      source,
    );
    expect(draft.flow[0]?.text).toBe(first);
  });

  it("knows the README's names, and says a title once", () => {
    const { draft } = checkAnswer(
      answer([claim({ text: "Queue the job. The queue is `BullMQ`." })]),
      source,
    );
    expect(draft.flow[0]?.text).toBe("The queue is `BullMQ`.");
  });
});

it("calls it too little when the path or the parts are mostly gone", () => {
  const { draft } = checkAnswer(answer([claim()]), source);
  expect(tooLittle(draft)).toBe("only 1 flow");
  const part = draft.flow[0]!;
  expect(
    tooLittle({
      ...draft,
      flow: [part, part, part],
      parts: [part, part, part],
    }),
  ).toBeNull();
});

it("drops a step in the twin of a function on the path, and what is said twice", () => {
  const at = (name: string) => [{ path: "g.py", name, line: 1 }];
  const step = (text: string, name: string) => ({
    title: "T",
    text,
    at: at(name),
  });
  const { flow, parts } = withoutStrays({
    flow: [
      step("Checks.", "GEval.measure"),
      step("Scores.", "GEval.measure"),
      step("Stores.", "GEval.a_measure"),
      step("Shows.", "render"),
    ],
    parts: [step("Shows.", "render"), step("Keeps.", "Cache")],
  });
  expect(flow.map(({ text }) => text)).toEqual([
    "Checks.",
    "Scores.",
    "Shows.",
  ]);
  expect(parts.map(({ text }) => text)).toEqual(["Keeps."]);
});
