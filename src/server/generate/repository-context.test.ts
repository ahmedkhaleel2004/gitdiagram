import { describe, expect, it } from "vitest";
import type { GithubData } from "./github";
import {
  condenseReadme,
  isArchitectureSource,
  prepareRepositoryContext,
  readingRules,
  rankSourcePaths,
  selectAnalysisModel,
  VIDEO_READING_LIMITS,
  digestReadme,
  MAX_SOURCE_FILE_BYTES,
} from "./repository-context";

function repository(paths: string[]): GithubData {
  return {
    defaultBranch: "main",
    fileTree: paths.join("\n"),
    readme: "README",
    isPrivate: false,
    stargazerCount: 0,
    pathTypes: new Map(paths.map((p) => [p, "blob"])),
  };
}

describe("repository evidence preparation", () => {
  it("keeps large framework entry points eligible while bounding fetched bytes", () => {
    const data = repository([
      "fastapi/applications.py",
      "fastapi/routing.py",
      "src/generated-client.ts",
    ]);
    data.sourceBlobs = new Map([
      ["fastapi/applications.py", { sha: "a".repeat(40), size: 220_000 }],
      ["fastapi/routing.py", { sha: "b".repeat(40), size: 180_000 }],
      [
        "src/generated-client.ts",
        { sha: "c".repeat(40), size: MAX_SOURCE_FILE_BYTES + 1 },
      ],
    ]);
    expect(rankSourcePaths(data, 12)).toEqual([
      "fastapi/applications.py",
      "fastapi/routing.py",
    ]);
  });
  it("samples file-based API entry points and their client lifecycle before peripheral helpers", () => {
    const selected = rankSourcePaths(
      repository([
        "package.json",
        "src/app/[owner]/[repo]/repo-page-client.tsx",
        "src/app/api/generate/stream/route.ts",
        "src/app/api/generate/cancel/route.ts",
        "src/app/api/diagram-state/route.ts",
        "src/app/api/healthz/route.ts",
        "src/hooks/useDiagram.ts",
        "src/lib/analytics-client.ts",
        "scripts/check-performance-budgets.mjs",
        ...Array.from({ length: 20 }, (_, i) => `src/helpers/client_${i}.ts`),
      ]),
      12,
    );
    expect(selected).toEqual(
      expect.arrayContaining([
        "src/app/[owner]/[repo]/repo-page-client.tsx",
        "src/app/api/generate/stream/route.ts",
        "src/app/api/generate/cancel/route.ts",
        "src/app/api/diagram-state/route.ts",
        "src/hooks/useDiagram.ts",
      ]),
    );
    expect(selected).not.toContain("scripts/check-performance-budgets.mjs");
    expect(
      selected.indexOf("src/app/api/generate/stream/route.ts"),
    ).toBeLessThan(
      selected.includes("src/lib/analytics-client.ts")
        ? selected.indexOf("src/lib/analytics-client.ts")
        : Infinity,
    );
    expect(selected.slice(0, 6)).not.toContain("src/app/api/healthz/route.ts");
  });
  it("keeps runtime stages instead of letting schemas and maintenance crowd them out", () => {
    const paths = [
      "pyproject.toml",
      "requirements.txt",
      "app/main.py",
      "app/api/v1/webhooks.py",
      "app/api/v1/router.py",
      "app/workers/tasks.py",
      ...["review", "rag", "llm", "embedding", "github"].map(
        (s) => `app/services/${s}_service.py`,
      ),
      ...Array.from({ length: 40 }, (_, i) => `app/schemas/record_${i}.py`),
      "alembic/env.py",
    ];
    const selected = rankSourcePaths(repository(paths), 12);
    expect(selected).toEqual(
      expect.arrayContaining([
        "app/api/v1/webhooks.py",
        "app/workers/tasks.py",
        "app/services/review_service.py",
        "app/services/rag_service.py",
        "app/services/llm_service.py",
      ]),
    );
    expect(selected).not.toContain("alembic/env.py");
    expect(selected.length).toBeLessThanOrEqual(12);
  });
  it.each([
    ".env",
    "src/secrets.ts",
    "credentials.json",
    "src/private_key.py",
    "src/api.test.ts",
    "tests/main.py",
    "vendor/server.go",
    "dist/index.js",
    "assets/x.js",
    "bench/index.js",
    "docs_src/tutorial/main.py",
    "examples_src/server/main.py",
    "e2e/SipSmoke/Program.cs",
    "cypress/support/index.ts",
    "src/__mocks__/api.ts",
    "demo/app.py",
    "src/Button.stories.tsx",
    "Resources/Dictionary.Designer.cs",
    "api/service_pb2.py",
    "api/service.pb.go",
  ])("excludes sensitive, generated and maintenance source %s", (path) => {
    expect(isArchitectureSource(path)).toBe(false);
  });
  it("bounds model context without changing the original path lookup", () => {
    const data = repository([
      "src/main.ts",
      ...Array.from(
        { length: 5000 },
        (_, i) => `src/feature_${i}/implementation.ts`,
      ),
    ]);
    data.readme = "A".repeat(100000);
    const context = prepareRepositoryContext(data, VIDEO_READING_LIMITS);
    expect(context.fileTree.length).toBeLessThanOrEqual(25_000);
    expect(context.readme.length).toBeLessThan(8_600);
    expect(context.fileTree).toContain("src/feature_11/");
    expect(data.pathTypes.size).toBe(5001);
    expect(context.treeTruncated).toBe(true);
  });
  it("keeps a file-based app's screens and libraries beside its many routes", () => {
    // One folder per route used to hand every slot to route.ts files
    // (devgroves/bigjsontool, #213), hiding the editor the routes serve.
    const routes = Array.from(
      { length: 12 },
      (_, index) => `app/api/route_${index}/route.ts`,
    );
    const selected = rankSourcePaths(
      repository([
        ...routes,
        "app/page.tsx",
        "app/components/JsonEditor.tsx",
        "app/lib/buildIndex.ts",
      ]),
      12,
    );
    expect(selected).toContain("app/page.tsx");
    expect(
      selected.filter((path) => path.endsWith("route.ts")).length,
    ).toBeLessThan(12);
  });
  it("prefers the module that implements behavior over a small barrel naming it", () => {
    // ProxyAuth (#218): each src/*/mod.rs only declared its siblings, and
    // took the slot that src/network/proxy.rs needed.
    const data = repository([
      "src/network/mod.rs",
      "src/network/proxy.rs",
      "src/token/mod.rs",
      "src/token/auth.rs",
    ]);
    data.sourceBlobs = new Map([
      ["src/network/mod.rs", { sha: "a".repeat(40), size: 742 }],
      ["src/network/proxy.rs", { sha: "b".repeat(40), size: 127_299 }],
      ["src/token/mod.rs", { sha: "c".repeat(40), size: 672 }],
      ["src/token/auth.rs", { sha: "d".repeat(40), size: 16_792 }],
    ]);
    const ranked = rankSourcePaths(data, 4);
    expect(ranked.indexOf("src/network/proxy.rs")).toBeLessThan(
      ranked.indexOf("src/network/mod.rs"),
    );
  });
  it("groups the tree by folder and says a folder's path once", () => {
    const context = prepareRepositoryContext(
      repository(["main.py", "src/b.ts", "src/a.ts", "src/ui/view.ts"]),
      VIDEO_READING_LIMITS,
    );
    expect(context.fileTree).toBe(
      "(root): main.py\nsrc/: a.ts b.ts\nsrc/ui/: view.ts",
    );
  });
  it("keeps the README's words without its badges, links and long tables", () => {
    expect(
      condenseReadme(
        '<p align="center">Fast</p>\n[![CI](https://a.b/c.svg)](https://a.b)\n\nUses [Redis](https://redis.io) & `a<b`.\n<!-- hidden -->\n---\n' +
          Array.from({ length: 9 }, (_, i) => `| ${i} |`).join("\n"),
      ),
    ).toBe(
      "Fast\nUses Redis & `a<b`.\n| 0 |\n| 1 |\n| 2 |\n| 3 |\n| 4 |\n| 5 |",
    );
  });
  it("counts pages, notebooks and documents where there is hardly any code", () => {
    const sources = (paths: string[]) => {
      const { isSource } = readingRules(repository(paths).pathTypes);
      return paths.filter(isSource);
    };
    expect(sources(["index.html", "js/main.js", "about.md"])).toEqual([
      "index.html",
      "js/main.js",
    ]);
    expect(sources(["a.ipynb", "README.md"])).toEqual(["a.ipynb"]);
    expect(
      sources(["README.md", "LICENSE.md", "docs/one.md", ".github/x.md"]),
    ).toEqual(["docs/one.md"]);
    // A real application's pages stay out, as before.
    const code = Array.from({ length: 8 }, (_, i) => `src/part${i}.ts`);
    expect(sources([...code, "public/index.html", "run.sh"])).toEqual(code);
  });
  it("shows more of a small repository, and most of a README on its own", () => {
    const rules = (paths: string[]) =>
      readingRules(repository(paths).pathTypes);
    const many = Array.from({ length: 30 }, (_, i) => `src/part${i}.ts`);
    expect(rules(many)).toMatchObject({
      readmeCharacters: 600,
      isSmall: false,
    });
    expect(rules(many).codeCharacters).toBe(0);
    expect(rules(["main.py"])).toMatchObject({
      readmeCharacters: 2_000,
      codeCharacters: 5_000,
      isSmall: true,
    });
    expect(rules(["README.md"]).readmeCharacters).toBe(5_000);
  });
  it("tells what a README says of the product, not its sponsors", () => {
    const readme = [
      "# frp",
      "## Sponsors",
      "Our sponsors make this possible, and here is a long line about them.",
      "## What is it?",
      "A fast reverse proxy that exposes a local server behind a firewall.",
      "## Installation",
      "Download the binary for your system and put it on your path somewhere.",
      "## Architecture",
      "A client keeps a control connection to the server and opens tunnels.",
    ].join("\n");
    const digest = digestReadme(readme, 600);
    expect(digest).toContain("fast reverse proxy");
    expect(digest).toContain("control connection");
    expect(digest).not.toMatch(/sponsors|binary/);
    expect(digestReadme(readme.repeat(50), 600).length).toBeLessThan(620);
    expect(digestReadme("", 600)).toBe("");
    // Asides are better than nothing.
    expect(digestReadme("## Install\nRun make, then run it.", 600)).toContain(
      "Run make",
    );
  });
  it("leaves tests out whatever the language calls them", () => {
    for (const path of [
      "okhttp/src/jvmTest/kotlin/CallTest.kt",
      "Tests/AlamofireTests/SessionTests.swift",
      "spec/models/user_spec.rb",
      "src/user_spec.rb",
      "okhttp-testing-support/src/main/Rule.kt",
      "src/Api.Tests/Client.cs",
    ])
      expect(isArchitectureSource(path), path).toBe(false);
    for (const path of ["src/contest.py", "src/latest/index.ts", "Contest.kt"])
      expect(isArchitectureSource(path), path).toBe(true);
  });
  it("reads a Java package that happens to be called samples", () => {
    expect(
      isArchitectureSource(
        "api/src/main/java/org/springframework/samples/petclinic/App.java",
      ),
    ).toBe(true);
    expect(
      isArchitectureSource(
        "src/main/java/com/example/demo/DemoApplication.java",
      ),
    ).toBe(true);
    expect(isArchitectureSource("samples/src/main/java/org/App.java")).toBe(
      false,
    );
  });
  it("reports GitHub's partial listing even when every listed path fits", () => {
    const data = repository(["src/main.ts"]);
    expect(
      prepareRepositoryContext(data, VIDEO_READING_LIMITS).treeTruncated,
    ).toBe(false);
    data.treeTruncated = true;
    expect(
      prepareRepositoryContext(data, VIDEO_READING_LIMITS).treeTruncated,
    ).toBe(true);
  });
});

describe("analysis model routing", () => {
  it("keeps managed architecture on the affordable configured model", () => {
    expect(
      selectAnalysisModel({ provider: "openai", model: "gpt-5.6-luna" }),
    ).toBe("gpt-5.6-luna");
  });
  it("preserves custom model and BYOK choices", () => {
    for (const params of [
      { provider: "openai" as const, model: "gpt-5.4" },
      { provider: "openrouter" as const, model: "openai/gpt-5.6-luna" },
      {
        provider: "openai" as const,
        model: "gpt-5.6-luna",
        apiKey: "user-key",
      },
    ]) {
      expect(selectAnalysisModel(params)).toBe(params.model);
    }
  });
});
