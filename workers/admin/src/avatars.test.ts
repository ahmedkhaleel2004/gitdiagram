import {
  afterEach,
  beforeEach,
  expect,
  it,
  setSystemTime,
  spyOn,
} from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Avatars } from "./avatars";

const realFetch = globalThis.fetch;
const photo = (id: number) => `https://avatars.githubusercontent.com/u/${id}`;
let dir: string;
let fetched: string[];
let convert: ReturnType<typeof spyOn>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gd-avatars-test-"));
  fetched = [];
  convert = spyOn(Bun, "spawn").mockImplementation((() => ({
    stdout: new Blob(["thumbnail"]).stream(),
    exited: Promise.resolve(0),
  })) as unknown as typeof Bun.spawn);
  globalThis.fetch = (async (url: URL) => {
    fetched.push(url.origin + url.pathname);
    return new Response("photo", { headers: { "content-type": "image/png" } });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  convert.mockRestore();
  globalThis.fetch = realFetch;
  setSystemTime();
  rmSync(dir, { recursive: true, force: true });
});

it("asks for a photo again a week later, whoever else came in between", async () => {
  setSystemTime(new Date("2026-12-01T00:00:00Z"));
  await new Avatars(dir).refresh([photo(1)]);
  setSystemTime(new Date("2026-12-05T00:00:00Z"));
  // Across a restart, too.
  const avatars = new Avatars(dir);
  await avatars.refresh([photo(1), photo(2)]);
  expect(fetched).toEqual([photo(1), photo(2)]);

  setSystemTime(new Date("2026-12-08T00:00:00Z"));
  await avatars.refresh([photo(1), photo(2)]);
  expect(fetched).toEqual([photo(1), photo(2), photo(1)]);
  await avatars.refresh([photo(1), photo(2)]);
  expect(fetched).toHaveLength(3);
});
