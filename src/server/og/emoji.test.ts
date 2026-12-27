// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createDiagramPicture } from "./diagram-picture";
import { drawPictureOf, withoutEmoji } from "./emoji";

const PNG = [0x89, 0x50, 0x4e, 0x47];
const picture = (label: string) => ({
  username: "acme",
  repo: "demo",
  graph: {
    groups: [],
    nodes: [
      { id: "a", label, type: "service", groupId: null, path: "src/a.ts" },
      { id: "b", label: "Store", type: "store", groupId: null, path: null },
    ],
    edges: [{ from: "a", to: "b", label: "saves" }],
  } as never,
});
const logged = () =>
  vi
    .mocked(console.error)
    .mock.calls.map(([line]) => JSON.parse(String(line)) as { event: string });

describe("emoji in a picture", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("takes every kind of emoji out of a text, and nothing else", () => {
    expect(withoutEmoji("🚀 Launch pad")).toBe("Launch pad");
    expect(withoutEmoji("Team 👩🏽‍💻 tools")).toBe("Team tools");
    expect(withoutEmoji("Flags 🇨🇦 and 1️⃣ keys")).toBe("Flags and keys");
    expect(withoutEmoji("❤️")).toBe("·");
    for (const same of ["API v2 (#1) *", "数据库 → Ünï", "Acme™ ©", "", " a "])
      expect(withoutEmoji(same)).toBe(same);
    const data = { n: 1.5, list: [{ label: "🔥 Hot", path: null }] };
    expect(withoutEmoji(data)).toEqual({
      n: 1.5,
      list: [{ label: "Hot", path: null }],
    });
    expect(data.list[0]!.label).toBe("🔥 Hot");
  });

  it("draws a real README picture when the emoji can't be fetched", async () => {
    const fetched = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetched);
    await expect(
      createDiagramPicture(picture("🦊 Fetcher")).then((response) =>
        response.arrayBuffer(),
      ),
    ).rejects.toThrow();
    const drawn = await drawPictureOf(
      picture("🦄 Launcher"),
      createDiagramPicture,
      "acme/demo",
    );
    expect([...drawn.png.subarray(0, 4)]).toEqual(PNG);
    expect(drawn.whole).toBe(false);
    expect(fetched).toHaveBeenCalled();
    expect(logged()).toEqual([
      expect.objectContaining({
        event: "og.emoji_left_out",
        repo: "acme/demo",
      }),
    ]);
  }, 30_000);

  it("gives up on emoji that never arrive", async () => {
    vi.useFakeTimers();
    const draw = vi.fn(async ({ label }: { label: string }) =>
      label.includes("🐢")
        ? new Promise<Response>(() => {})
        : new Response(`drew ${label}`),
    );
    const drawing = drawPictureOf({ label: "🐢 Slow" }, draw, "acme/demo");
    await vi.advanceTimersByTimeAsync(5_000);
    const { png, whole } = await drawing;
    expect(png.toString()).toBe("drew Slow");
    expect(whole).toBe(false);
  });

  it("draws once when the emoji arrive, and passes on any other failure", async () => {
    const draw = vi.fn(async () => new Response("png"));
    expect(await drawPictureOf({ label: "🚀" }, draw, "a/b")).toMatchObject({
      whole: true,
    });
    expect(draw).toHaveBeenCalledTimes(1);
    const broken = vi.fn().mockRejectedValue(new Error("resvg failed"));
    await expect(drawPictureOf({ label: "x" }, broken, "a/b")).rejects.toThrow(
      "resvg failed",
    );
    expect(broken).toHaveBeenCalledTimes(1);
  });
});
