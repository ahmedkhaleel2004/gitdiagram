import type { Walkthrough } from "./walkthrough";

const at = [{ path: "src/a b/main.ts", name: "Server.start", line: 12 }];

export const walkthroughFixture: Walkthrough = {
  version: "1",
  commit: "0123456789abcdef0123456789abcdef01234567",
  writtenAt: "2026-12-25T00:00:00.000Z",
  model: "test",
  opening: "One server owns a queue.",
  flowTitle: "From a call to a result",
  flow: [
    { title: "Accept the call", text: "`start` accepts it.", at },
    { title: "Answer", text: "The result goes back.", at },
  ],
  parts: [{ title: "Queue", text: "Holds the jobs in order.", at }],
  choices: [],
  start: [{ title: "Server.start", text: "Shows the whole path.", at }],
};
