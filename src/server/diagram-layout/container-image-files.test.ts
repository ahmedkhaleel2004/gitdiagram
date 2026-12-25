import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { containerImageFiles } from "../../../scripts/container-image-files.mjs";
import { DIAGRAM_CARVING_FILES } from "../../../scripts/diagram-carving-version.mjs";
import { DIAGRAM_LAYOUT_FILES } from "../../../scripts/diagram-layout-version.mjs";
import { isContainerPath } from "~/lib/cloudflare-edge";

const root = join(__dirname, "../../..");

describe("the render containers' image tag", () => {
  it("covers every file the layout version hashes", async () => {
    const files = await containerImageFiles(root);
    for (const file of DIAGRAM_LAYOUT_FILES) expect(files).toContain(file);
    for (const file of DIAGRAM_CARVING_FILES) expect(files).toContain(file);
    expect(files).toContain("scripts/diagram-carving-version.mjs");
    // The ELK worker, which the engine's import graph never names.
    expect(files).toContain("src/features/diagram/elk-in-worker.ts");
    expect(files).toContain("src/app/api/internal/diagram-layout/route.ts");
  });

  it("covers every route the Worker hands to a container", async () => {
    const files = await containerImageFiles(root);
    const routes = globSync("src/app/api/**/route.ts", { cwd: root }).filter(
      (file) =>
        isContainerPath(file.slice("src/app".length, -"/route.ts".length)),
    );
    expect(routes.length).toBe(5);
    for (const route of routes) expect(files).toContain(route);
    // What the browse index drain writes the index with.
    expect(files).toContain("src/server/storage/browse-diagrams.ts");
  });
});

describe("the Dockerfile", () => {
  it("takes every setting the client is built with", () => {
    const read = (file: string) => readFileSync(join(root, file), "utf8");
    const settings = read(".env.example")
      .split("\n")
      .filter((line) => line.startsWith("NEXT_PUBLIC_"))
      .map((line) => line.split("=")[0]!);
    expect(settings).toContain("NEXT_PUBLIC_GITHUB_CONNECT");
    const lines = read("Dockerfile").split("\n");
    for (const name of settings) {
      expect(lines).toContain(`ARG ${name}`);
      expect(lines).toContain(`ENV ${name}=$${name}`);
    }
  });
});
