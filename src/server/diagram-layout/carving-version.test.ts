import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { appendFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

import {
  DIAGRAM_CARVING_FILES,
  diagramCarvingVersion,
} from "../../../scripts/diagram-carving-version.mjs";

const root = join(__dirname, "../../..");

describe("the carving version", () => {
  it("covers every file the first drawing's code is made of", async () => {
    const { metafile } = await build({
      absWorkingDir: root,
      entryPoints: ["src/features/diagram/first-drawing.ts"],
      bundle: true,
      write: false,
      metafile: true,
      packages: "external",
      format: "esm",
      logLevel: "silent",
    });
    // Its whole import graph, and no package: one would need its version in.
    expect(Object.keys(metafile.inputs).sort()).toEqual(DIAGRAM_CARVING_FILES);
    const packages = Object.values(metafile.inputs).flatMap((input) =>
      input.imports.filter((each) => each.external),
    );
    expect(packages).toEqual([]);
  });

  it("changes with any one of them", () => {
    const copy = mkdtempSync(join(tmpdir(), "carving-version-"));
    try {
      for (const file of DIAGRAM_CARVING_FILES) {
        mkdirSync(dirname(join(copy, file)), { recursive: true });
        cpSync(join(root, file), join(copy, file));
      }
      const url = pathToFileURL(`${copy}/`);
      const version = diagramCarvingVersion(url);
      expect(version).toBe(diagramCarvingVersion(pathToFileURL(`${root}/`)));
      for (const file of DIAGRAM_CARVING_FILES) {
        const text = readFileSync(join(copy, file));
        appendFileSync(join(copy, file), "\n// changed\n");
        expect(diagramCarvingVersion(url)).not.toBe(version);
        writeFileSync(join(copy, file), text);
      }
      expect(diagramCarvingVersion(url)).toBe(version);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});
