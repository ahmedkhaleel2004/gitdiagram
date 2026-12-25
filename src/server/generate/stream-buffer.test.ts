// @vitest-environment node
import { describe, expect, it } from "vitest";

import { coalesceTextChunks } from "~/server/generate/stream-buffer";

async function collect(source: AsyncIterable<string>): Promise<string[]> {
  const chunks: string[] = [];
  for await (const chunk of source) {
    chunks.push(chunk);
  }
  return chunks;
}

describe("coalesceTextChunks", () => {
  it("preserves every character in order while reducing synchronous deltas", async () => {
    async function* source() {
      yield "first";
      yield " ";
      yield "second";
      yield " ";
      yield "third";
    }

    const chunks = await collect(coalesceTextChunks(source()));

    expect(chunks).toEqual(["first", " second third"]);
    expect(chunks.join("")).toBe("first second third");
  });

  it("flushes a batch at the size bound of 2,048 characters", async () => {
    const [b, c, d] = ["b", "c", "d"].map((letter) => letter.repeat(1_024));
    async function* source() {
      yield "a";
      yield b!;
      yield c!;
      yield d!;
    }

    await expect(collect(coalesceTextChunks(source()))).resolves.toEqual([
      "a",
      `${b}${c}`,
      d,
    ]);
  });

  it("does not prefetch source chunks while the consumer handles a batch", async () => {
    let requested = 0;
    let releaseSecond!: () => void;
    const secondReady = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    async function* source() {
      requested += 1;
      yield "first";
      requested += 1;
      await secondReady;
      yield "second";
    }

    const iterator = coalesceTextChunks(source())[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toMatchObject({ value: "first" });
    expect(requested).toBe(1);

    const second = iterator.next();
    expect(requested).toBe(2);
    releaseSecond();
    await expect(second).resolves.toMatchObject({ value: "second" });
    await iterator.return?.();
  });
});
