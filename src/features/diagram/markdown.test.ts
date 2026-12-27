// @vitest-environment node
import { describe, expect, it } from "vitest";
import { missingDiagramMarkdown, repositoryMarkdown } from "./markdown";
import type { DiagramReadout } from "./readout";
import { walkthroughFixture } from "./walkthrough.fixture";

const readout: DiagramReadout = {
  explanation: "## Overview\nDemo serves an API.",
  entryPoints: [
    {
      label: "API server",
      path: "src/server.ts",
      href: "https://github.com/acme/demo/blob/main/src/server.ts",
    },
  ],
  groups: [
    {
      id: "backend",
      label: "Backend",
      description: "Server side",
      components: [
        {
          id: "api",
          label: "API",
          type: "service",
          description: "Answers requests",
          path: "api/server.py",
          href: "https://github.com/acme/demo/blob/main/api/server.py",
        },
        {
          id: "user",
          label: "User",
          type: "component",
          description: null,
          path: null,
          href: null,
        },
      ],
    },
  ],
  connections: [
    {
      from: "User",
      to: "API",
      label: "calls",
      description: "Over HTTPS",
      evidencePath: "src/client.ts",
    },
  ],
  componentCount: 2,
  lastSuccessfulAt: "2026-09-19T12:00:00Z",
};

describe("repositoryMarkdown", () => {
  it("follows the overview with the path through the code", () => {
    const params = {
      owner: "acme",
      repo: "demo",
      diagram: "flowchart TD\n  A --> B",
      readout,
    };
    const markdown = repositoryMarkdown({
      ...params,
      walkthrough: walkthroughFixture,
    });
    expect(markdown).toContain(
      "### From a call to a result\n\n1. **Accept the call**: `start` accepts it. [`src/a b/main.ts:12`](https://github.com/acme/demo/blob/0123456789abcdef0123456789abcdef01234567/src/a%20b/main.ts#L12) (`Server.start`)",
    );
    expect(markdown.indexOf("Demo serves an API.")).toBeGreaterThan(-1);
    expect(markdown.indexOf("Demo serves an API.")).toBeLessThan(
      markdown.indexOf("## Through the code"),
    );
    expect(markdown).not.toContain("Main entry points");
    expect(markdown).toContain("## Components");
    expect(repositoryMarkdown({ ...params, walkthrough: null })).toBe(
      repositoryMarkdown(params),
    );
  });

  it("holds the overview, Mermaid, components and connections", () => {
    const markdown = repositoryMarkdown({
      owner: "acme",
      repo: "demo",
      diagram: "flowchart TD\n  A --> B",
      readout,
      videoUrl: "https://gitdiagram.com/acme/demo/video",
    });

    expect(markdown).toContain("# acme/demo architecture");
    expect(markdown).toContain(
      "Main entry points: [`src/server.ts`](https://github.com/acme/demo/blob/main/src/server.ts) (API server)",
    );
    expect(markdown).toContain("(last updated 2026-09-19)");
    expect(markdown).toContain(
      "- Interactive diagram: https://gitdiagram.com/acme/demo",
    );
    expect(markdown).toContain("- Repository: https://github.com/acme/demo");
    expect(markdown).toContain(
      "- Video tour (about a minute): https://gitdiagram.com/acme/demo/video",
    );
    expect(markdown).toContain(
      "## Overview\n\n#### Overview\nDemo serves an API.",
    );
    expect(markdown).toContain("```mermaid\nflowchart TD\n  A --> B\n```");
    expect(markdown).toContain(
      "- [API](https://github.com/acme/demo/blob/main/api/server.py): service · Answers requests · `api/server.py`",
    );
    expect(markdown).toContain("- **User**\n");
    expect(markdown).toContain(
      "- User → API: calls · Over HTTPS (evidence: `src/client.ts`)",
    );
    expect(markdown.endsWith("\n")).toBe(true);
  });

  it("leaves out the video line without a video, and never ends a fence early", () => {
    const markdown = repositoryMarkdown({
      owner: "acme",
      repo: "demo",
      diagram: 'flowchart TD\n  A["```"]',
      readout,
    });
    expect(markdown).not.toContain("Video tour");
    expect(markdown).toContain('````mermaid\nflowchart TD\n  A["```"]\n````');
  });
});

describe("the sponsor line", () => {
  it("is labelled and links only through the site's click-through", () => {
    const markdown = repositoryMarkdown({
      owner: "acme",
      repo: "demo",
      diagram: "flowchart TD\n  A --> B",
      readout,
      sponsor: {
        name: "Acme",
        message: "Ship\nfaster.",
        action: "Try Acme",
        url: "https://gitdiagram.com/out/acme-2027-01?placement=markdown",
      },
    });
    expect(markdown).toContain(
      "\n\nSponsored by [Acme](https://gitdiagram.com/out/acme-2027-01?placement=markdown): Ship faster. [Try Acme](https://gitdiagram.com/out/acme-2027-01?placement=markdown)\n\n## Overview",
    );
  });

  it("is absent without a sponsor", () => {
    const markdown = repositoryMarkdown({
      owner: "acme",
      repo: "demo",
      diagram: "flowchart TD\n  A --> B",
      readout,
    });
    expect(markdown).not.toContain("Sponsored");
  });
});

describe("missingDiagramMarkdown", () => {
  it("tells the agent how to make one", () => {
    const markdown = missingDiagramMarkdown("acme", "demo");
    expect(markdown).toContain("no stored diagram of acme/demo yet");
    expect(markdown).toContain("open https://gitdiagram.com/acme/demo");
  });
});
