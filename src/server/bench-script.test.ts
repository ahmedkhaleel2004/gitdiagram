import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { expect, it } from "vitest";

const script = join(__dirname, "../../scripts/bench.mjs");

it("scripts/bench.mjs files each region's numbers under its own city", () => {
  // Globalping leaves out a city that has no probe online: Johannesburg here.
  const globalping = `
    const wait = globalThis.setTimeout;
    globalThis.setTimeout = (work, _ms, ...rest) => wait(work, 0, ...rest);
    const probe = (city, firstByte) => ({
      probe: { city, country: "", network: "" },
      result: { statusCode: 200, headers: {}, timings: { firstByte } },
    });
    globalThis.fetch = async (url, init) =>
      Response.json(
        init?.method === "POST"
          ? { id: "one" }
          : {
              status: "finished",
              results: [probe("São Paulo", 11), probe("Mumbai", 22), probe("Sydney", 33)],
            },
      );`;
  const { stdout } = spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(globalping)}`,
      script,
      ...["global", "--only", "home", "--rounds", "1"],
      ...["--cities", "Sao Paulo,Johannesburg,Mumbai,Sydney"],
    ],
    { encoding: "utf8" },
  );
  expect(stdout).toContain("| home | 11, - | - | 22, - | 33, - |");
});
