// @vitest-environment node
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { plainScript } from "../../scripts/cf-plain-script.mjs";

const OVER_LATIN_1 = /[^\u0000-\u00ff]/g;

it("means the same with every character within Latin-1", () => {
  const script = [
    "[",
    "/^[₊₋₀₁ₓ]+$/.test('\\u208a\\u2081'),",
    "/[│├└─|`+]/.exec('a\\u251cb').index,",
    "/^😀$/u.test('\\ud83d\\ude00'),",
    "/^é$/.test('é'),",
    "'x│'.length,",
    "]",
  ].join("");
  const plain = plainScript(script);
  expect(plain.match(OVER_LATIN_1)).toBeNull();
  expect(runInNewContext(plain)).toEqual(runInNewContext(script));
  expect(runInNewContext(plain)).toEqual([true, 1, true, true, 2]);
});

it("the site's own code adds none to the server's script", async () => {
  // Bundled as wrangler does it; what OpenNext built is escaped after the build.
  const { outputFiles } = await build({
    entryPoints: ["cloudflare/server.ts"],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    external: ["../.open-next/*", "cloudflare:*", "node:*"],
    logLevel: "silent",
  });
  const script = outputFiles[0]!.text;
  // The line, so a stray one (a dash in a comment, as a rule) is easy to find.
  const lines = script
    .split("\n")
    .filter((line) => line.search(OVER_LATIN_1) >= 0)
    .map((line) => line.trim());
  // One is known: a dash in a comment of sponsor-campaign.ts, a file only its
  // owner changes. While it is there the script still takes twice the memory.
  expect(lines.filter((line) => !line.includes("the booked run is"))).toEqual(
    [],
  );
});
