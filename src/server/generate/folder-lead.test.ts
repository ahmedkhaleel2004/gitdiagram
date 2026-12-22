import { describe, expect, it } from "vitest";
import { leadingFiles, leadOf, type Lead } from "./folder-lead";

const lead = (path: string, score: number): Lead => ({ path, score });

describe("the file that leads a folder", () => {
  it("is what others come in by, not what is long or leads a part of it", () => {
    const files = {
      "pkg/kubelet/kubelet.go": 90_000,
      "pkg/kubelet/pods.go": 95_000,
      // It leads another part, not this one.
      "pkg/kubelet/volumes/kubelet.go": 300_000,
      "pkg/kubelet/kubelet_types.go": 90_000,
      "pkg/kubelet/table.go": 400_000,
    };
    const found = leadingFiles({
      folder: "pkg/kubelet/",
      files: Object.keys(files),
      size: (path) => files[path as keyof typeof files],
      users: new Map([
        ["pkg/kubelet/kubelet.go", ["cmd/a.go", "cmd/b.go"]],
        // Its own folder using it says nothing of the way in.
        ["pkg/kubelet/pods.go", ["pkg/kubelet/kubelet.go"]],
      ]),
      links: new Map(),
      isFiller: (path) => path.endsWith("table.go"),
    }).map(({ path }) => path);
    expect(found[0]).toBe("pkg/kubelet/kubelet.go");
    expect(found).not.toContain("pkg/kubelet/table.go");
    expect(found).not.toContain("pkg/kubelet/volumes/kubelet.go");
    expect(found.indexOf("pkg/kubelet/kubelet_types.go")).toBeGreaterThan(1);
  });

  it("opens where its name says what the box is", () => {
    const leads = [
      lead("react_compiler/program.rs", 8),
      lead("react_compiler/pipeline.rs", 7.5),
    ];
    expect(leadOf("react_compiler", leads, "Compiler pipeline")).toBe(
      "react_compiler/pipeline.rs",
    );
    expect(leadOf("react_compiler", leads, "Compiler")).toBeNull();
    // It has the name, but next to nothing uses it.
    expect(
      leadOf("sync", [lead("sync/run.ts", 9), lead("sync/sync.ts", 2)], "Sync"),
    ).toBeNull();
    expect(
      leadOf("auth", [lead("auth/auth.exception.ts", 7)], "Authentication"),
    ).toBeNull();
  });

  it("opens far ahead of the others only as what the box is about", () => {
    const ahead = (name: string) => [
      lead(`workflow_engine/${name}`, 9),
      lead("workflow_engine/registry.py", 6),
    ];
    const open = (name: string, label: string) =>
      leadOf("workflow_engine", ahead(name), label);
    expect(open("preview.py", "Workflow rule")).toBeNull();
    expect(open("server.py", "Workflow rule")).toBe(
      "workflow_engine/server.py",
    );
  });

  it("does not stand for a category it is one of", () => {
    const leads = [
      lead("controllers/deployment_controller.ts", 9),
      lead("controllers/job.ts", 6),
    ];
    expect(leadOf("controllers", leads, "Workload controllers")).toBeNull();
    // Unless it bears the name: stories/Stories.kt.
    expect(leadOf("stories", [lead("stories/Stories.kt", 7)], "Stories")).toBe(
      "stories/Stories.kt",
    );
  });
});
