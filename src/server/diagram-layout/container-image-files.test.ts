import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { containerImageFiles } from "../../../scripts/container-image-files.mjs";
import { DIAGRAM_CARVING_FILES } from "../../../scripts/diagram-carving-version.mjs";
import { DIAGRAM_LAYOUT_FILES } from "../../../scripts/diagram-layout-version.mjs";

describe("the render containers' image tag", () => {
  it("covers every file the layout version hashes", async () => {
    const files = await containerImageFiles(join(__dirname, "../../.."));
    for (const file of DIAGRAM_LAYOUT_FILES) expect(files).toContain(file);
    for (const file of DIAGRAM_CARVING_FILES) expect(files).toContain(file);
    expect(files).toContain("scripts/diagram-carving-version.mjs");
    // The ELK worker, which the engine's import graph never names.
    expect(files).toContain("src/features/diagram/elk-in-worker.ts");
    expect(files).toContain("src/app/api/internal/diagram-layout/route.ts");
  });
});
