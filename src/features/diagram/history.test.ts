import { beforeEach, describe, expect, it } from "vitest";
import {
  MAX_DIAGRAM_HISTORY,
  pushDiagramVersion,
  readDiagramHistory,
  writeDiagramHistory,
} from "./history";

describe("diagram history", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("deduplicates identical diagram code and preserves existing id", () => {
    const first = pushDiagramVersion([], {
      diagram: "flowchart TD\n  A --> B",
      explanation: "Initial",
      createdAt: "2026-12-09T10:00:00.000Z",
      source: "stored",
    });

    const duplicate = pushDiagramVersion(first.versions, {
      diagram: "  flowchart TD\n  A --> B  ",
      explanation: "Duplicate",
      createdAt: "2026-12-09T10:05:00.000Z",
      source: "generated",
    });

    expect(duplicate.versions).toHaveLength(1);
    expect(duplicate.activeId).toBe(first.activeId);
  });

  it("caps stored history at MAX_DIAGRAM_HISTORY newest versions", () => {
    let versions = pushDiagramVersion([], {
      diagram: "flowchart TD\n  V0 --> End",
      createdAt: "2026-12-09T10:00:00.000Z",
      source: "stored",
    }).versions;

    for (let i = 1; i <= MAX_DIAGRAM_HISTORY + 1; i += 1) {
      versions = pushDiagramVersion(versions, {
        diagram: `flowchart TD\n  V${i} --> End`,
        createdAt: `2026-12-09T10:0${i}:00.000Z`,
        source: "generated",
      }).versions;
    }

    expect(versions).toHaveLength(MAX_DIAGRAM_HISTORY);
    expect(versions[0]?.diagram).toContain(`V${MAX_DIAGRAM_HISTORY + 1}`);
    expect(versions.at(-1)?.diagram).toContain("V2");
  });

  it("persists and reloads valid history entries per repository", () => {
    const { versions } = pushDiagramVersion([], {
      diagram: "flowchart TD\n  App --> DB",
      explanation: "App talks to DB",
      createdAt: "2026-12-09T10:00:00.000Z",
      source: "generated",
    });

    writeDiagramHistory("Owner/Repo", versions);

    expect(readDiagramHistory("owner/repo")).toEqual(versions);
    expect(readDiagramHistory("other/repo")).toEqual([]);
  });
});
