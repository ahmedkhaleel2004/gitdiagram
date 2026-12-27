import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { walkthroughFixture } from "~/features/diagram/walkthrough.fixture";

const { getJsonObject, putJsonObject, logEvent } = vi.hoisted(() => ({
  getJsonObject: vi.fn(),
  putJsonObject: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("~/server/storage/r2", () => ({ getJsonObject, putJsonObject }));
vi.mock("~/server/log", () => ({ logEvent, errorText: String }));

import { readWalkthrough, writeWalkthrough } from "./store";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("R2_PUBLIC_BUCKET", "public");
  vi.stubEnv("WALKTHROUGH_STORE_DIR", "");
});
afterEach(() => vi.unstubAllEnvs());

it("reads and writes one object in the public bucket", async () => {
  getJsonObject.mockResolvedValue(walkthroughFixture);
  expect(await readWalkthrough("Acme", "Demo")).toEqual({
    walkthrough: walkthroughFixture,
  });
  await writeWalkthrough("Acme", "Demo", walkthroughFixture);
  const key = "walkthrough/v1/acme/demo.json";
  expect(getJsonObject).toHaveBeenCalledWith("public", key);
  expect(putJsonObject).toHaveBeenCalledWith("public", key, walkthroughFixture);
});

it("says nothing when there is none, and logs one that does not fit", async () => {
  getJsonObject.mockResolvedValueOnce(null);
  expect(await readWalkthrough("a", "b")).toEqual({ walkthrough: null });
  expect(logEvent).not.toHaveBeenCalled();
  getJsonObject.mockResolvedValueOnce({
    ...walkthroughFixture,
    commit: "main",
  });
  expect(await readWalkthrough("a", "b")).toEqual({ walkthrough: null });
  expect(logEvent).toHaveBeenCalledWith(
    "error",
    "walkthrough.invalid",
    expect.anything(),
  );
});

it("hands a failed read back instead of throwing", async () => {
  const error = new Error("R2");
  getJsonObject.mockRejectedValue(error);
  expect(await readWalkthrough("a", "b")).toEqual({ walkthrough: null, error });
});

it("keeps to a local folder when one is set", async () => {
  const dir = await mkdtemp(join(tmpdir(), "walkthrough-"));
  vi.stubEnv("WALKTHROUGH_STORE_DIR", dir);
  expect(await readWalkthrough("acme", "demo")).toEqual({ walkthrough: null });
  await mkdir(join(dir, "walkthrough/v1/acme"), { recursive: true });
  await writeFile(
    join(dir, "walkthrough/v1/acme/demo.json"),
    JSON.stringify(walkthroughFixture),
  );
  expect((await readWalkthrough("acme", "demo")).walkthrough).toEqual(
    walkthroughFixture,
  );
  await writeWalkthrough("acme", "other", walkthroughFixture);
  expect(putJsonObject).not.toHaveBeenCalled();
});
