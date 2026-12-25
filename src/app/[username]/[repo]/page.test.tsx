// @vitest-environment node
import { JSDOM } from "jsdom";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// React's cache() keeps nothing outside a server render: inside
// `inOneRequest` it does here what it does there, one call per arguments.
const { inOneRequest, requestCache } = vi.hoisted(() => {
  let held: Map<unknown, Map<string, unknown>> | null = null;
  return {
    inOneRequest: async (work: () => Promise<void>) => {
      held = new Map();
      await work().finally(() => (held = null));
    },
    requestCache:
      <Args extends unknown[], Result>(read: (...args: Args) => Result) =>
      (...args: Args): Result => {
        if (!held) return read(...args);
        const calls = held.get(read) ?? new Map<string, unknown>();
        held.set(read, calls);
        const key = JSON.stringify(args);
        if (!calls.has(key)) calls.set(key, read(...args));
        return calls.get(key) as Result;
      },
  };
});
const {
  cachedReads,
  getStoredDiagramState,
  permanentRedirect,
  readHubIndex,
  readRelatedShard,
  readWalkthrough,
} = vi.hoisted(() => ({
  readWalkthrough: vi.fn(async (): Promise<unknown> => ({ walkthrough: null })),
  cachedReads: [] as Array<{ key: string; revalidate: number }>,
  getStoredDiagramState: vi.fn(),
  readHubIndex: vi.fn(async (): Promise<unknown> => null),
  readRelatedShard: vi.fn(async (): Promise<unknown> => ({
    version: 1,
    updatedAt: "2026-11-09T00:00:00Z",
    repositories: {},
  })),
  permanentRedirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("react", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  cache: requestCache,
}));
vi.mock("next/cache", () => ({
  unstable_cache:
    (
      read: () => Promise<unknown>,
      keys: string[],
      options: { revalidate: number },
    ) =>
    () => {
      cachedReads.push({ key: keys[0]!, revalidate: options.revalidate });
      return read();
    },
}));
vi.mock("next/navigation", () => ({ permanentRedirect }));
vi.mock("~/server/storage/artifact-store", () => ({ getStoredDiagramState }));
vi.mock("~/server/storage/related-diagrams", () => ({ readRelatedShard }));
vi.mock("~/server/storage/architecture-hubs", () => ({
  readHubIndex,
  readHubPage: vi.fn(),
}));
vi.mock("~/server/walkthrough/store", () => ({ readWalkthrough }));
vi.mock("./repo-page-client", () => ({ default: () => null }));

import { JsonLd } from "~/components/json-ld";
import { walkthroughFixture } from "~/features/diagram/walkthrough.fixture";
import RepoPageClient from "./repo-page-client";
import Repo, { generateMetadata } from "./page";
import { CodeAhead } from "./code-ahead";
import { PlaceholderRepo } from "./placeholder-repo";

type ClientProps = {
  initialState: unknown;
  readout?: ReactNode;
};

/** The page's children: its JSON-LD script and the client workspace. */
function parts(page: ReactElement) {
  const children = (page.props as { children: ReactNode[] }).children.filter(
    isValidElement,
  );
  const client = children.find((child) => child.type === RepoPageClient) as
    ReactElement<ClientProps> | undefined;
  const jsonLd = children.find((child) => child.type === JsonLd) as
    | ReactElement<{ data: { "@graph": Array<Record<string, unknown>> } }>
    | undefined;
  const script = children.find((child) => child.type === "script");
  return { client: client!, jsonLd: jsonLd!, script };
}

const storedState = {
  diagram: [
    "flowchart TD",
    '  node_app["App"]',
    '  node_db[("Store")]',
    "  node_app --> node_db",
    '  click node_app "https://github.com/acme/demo/blob/main/src/app.ts"',
  ].join("\n"),
  explanation:
    "Demo is a small service that stores notes. Requests enter the app and are written to the store.",
  graph: {
    groups: [{ id: "core", label: "Core", description: "The service" }],
    nodes: [
      {
        id: "app",
        label: "App",
        type: "service",
        description: "Handles requests",
        groupId: "core",
        path: "src/app.ts",
        shape: "box",
      },
      {
        id: "db",
        label: "Store",
        type: "database",
        description: null,
        groupId: null,
        path: null,
        shape: "database",
      },
    ],
    edges: [
      {
        from: "app",
        to: "db",
        label: "writes notes",
        description: null,
        style: null,
      },
    ],
  },
  latestSessionAudit: null,
  lastSuccessfulAt: "2026-09-19T00:00:00Z",
  stargazerCount: 1_200,
};

describe("repository page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cachedReads.length = 0;
  });

  it("shows the longer explanation when the repository has one", async () => {
    getStoredDiagramState.mockResolvedValue(storedState);
    readWalkthrough.mockResolvedValueOnce({ walkthrough: walkthroughFixture });
    const page = await Repo({
      params: Promise.resolve({ username: "acme", repo: "demo" }),
    });
    const html = renderToStaticMarkup(<>{parts(page).client.props.readout}</>);
    expect(html).toContain("Demo is a small service");
    expect(html).toContain(walkthroughFixture.flowTitle);
    expect(cachedReads.map(({ key }) => key)).not.toContain(
      "repo-page-storage-failure",
    );
  });

  it("keeps a page without it only briefly when the read failed", async () => {
    getStoredDiagramState.mockResolvedValue(storedState);
    readWalkthrough.mockResolvedValueOnce({
      walkthrough: null,
      error: new Error("R2"),
    });
    const page = await Repo({
      params: Promise.resolve({ username: "acme", repo: "demo" }),
    });
    const html = renderToStaticMarkup(<>{parts(page).client.props.readout}</>);
    expect(html).toContain("Demo is a small service");
    expect(cachedReads).toContainEqual({
      key: "repo-page-storage-failure",
      revalidate: 60,
    });
  });

  it("uses the same lowercase image URL for both social platforms", async () => {
    getStoredDiagramState.mockResolvedValue(null);
    const metadata = await generateMetadata({
      params: Promise.resolve({ username: "Acme", repo: "Demo" }),
    });

    expect(metadata.alternates?.canonical).toBe("/acme/demo");
    expect(metadata.openGraph?.images).toEqual(metadata.twitter?.images);
    expect(metadata.openGraph?.images).toEqual([
      expect.objectContaining({
        url: "https://gitdiagram.com/acme/demo/opengraph-image",
        width: 1200,
        height: 630,
      }),
    ]);
  });

  it("titles and describes a stored diagram from its explanation", async () => {
    getStoredDiagramState.mockResolvedValue(storedState);
    const metadata = await generateMetadata({
      params: Promise.resolve({ username: "acme", repo: "demo" }),
    });

    expect(metadata.title).toBe(
      "Demo architecture diagram: how acme/demo is structured",
    );
    expect(metadata.description).toBe(
      "Demo is a small service that stores notes. Requests enter the app and are written to the store.",
    );
    expect(metadata.alternates?.types).toEqual({
      "text/markdown": "/acme/demo.md",
    });
    expect(metadata.robots).toBeUndefined();
    // Read straight from storage: nothing copied into the data cache.
    expect(cachedReads).toEqual([]);
  });

  it("lets a reviewed smaller diagram qualify only while it has useful source links and detail", async () => {
    const params = Promise.resolve({
      username: "FlightCtl",
      repo: "FlightCtl",
    });
    const nodes = Array.from({ length: 5 }, (_, i) => ({
      ...storedState.graph.nodes[0],
      id: "part" + i,
      path: "src/part" + i + ".go",
    }));
    const edges = nodes
      .slice(1)
      .map((n) => ({ ...storedState.graph.edges[0], from: "part0", to: n.id }));
    const graph = { ...storedState.graph, nodes, edges };
    const state = {
      ...storedState,
      stargazerCount: 166,
      explanation: storedState.explanation.repeat(3),
      graph,
    };
    getStoredDiagramState.mockResolvedValue(state);
    expect((await generateMetadata({ params })).robots).toBeUndefined();
    const hidden = { googleBot: { index: false, follow: true } };
    expect(
      (
        await generateMetadata({
          params: Promise.resolve({ username: "fork", repo: "flightctl" }),
        })
      ).robots,
    ).toMatchObject(hidden);
    for (const change of [
      { graph: null },
      { graph: { ...graph, edges: edges.slice(0, 3) } },
      {
        graph: {
          ...graph,
          nodes: nodes.map((n) => ({ ...n, path: "main.go" })),
        },
      },
      { explanation: "A short stub." },
    ]) {
      getStoredDiagramState.mockResolvedValue({ ...state, ...change });
      expect((await generateMetadata({ params })).robots).toMatchObject(hidden);
    }
  });

  it("hides a thin page from Googlebot alone", async () => {
    const hidden = {
      index: true,
      follow: true,
      googleBot: { index: false, follow: true },
    };
    for (const state of [
      { ...storedState, stargazerCount: 12 },
      { ...storedState, stargazerCount: undefined },
      // An old diagram: a picture and a paragraph, no components.
      { ...storedState, graph: null },
    ]) {
      getStoredDiagramState.mockResolvedValue(state);
      const metadata = await generateMetadata({
        params: Promise.resolve({ username: "acme", repo: "demo" }),
      });
      expect(metadata.robots).toEqual(hidden);
    }
    // A renamed repository has its page under the current name.
    getStoredDiagramState.mockResolvedValue(storedState);
    const renamed = await generateMetadata({
      params: Promise.resolve({ username: "facebook", repo: "react" }),
    });
    expect(renamed.robots).toEqual(hidden);
  });

  it("spells the repository as GitHub does when the stored diagram knows", async () => {
    getStoredDiagramState.mockResolvedValue({
      ...storedState,
      githubName: "Acme/DemoKit",
    });
    const metadata = await generateMetadata({
      params: Promise.resolve({ username: "acme", repo: "demokit" }),
    });
    expect(metadata.title).toBe(
      "DemoKit architecture diagram: how Acme/DemoKit is structured",
    );
    expect(metadata.openGraph?.title).toBe(metadata.title);
    expect(metadata.twitter?.title).toBe(metadata.title);
    expect(metadata.openGraph?.images).toEqual([
      expect.objectContaining({ alt: "Acme/DemoKit architecture diagram" }),
    ]);
    // The addresses stay lowercase.
    expect(metadata.alternates?.canonical).toBe("/acme/demokit");
  });

  it("keeps a page with no diagram out of the index, but not after a failed read", async () => {
    getStoredDiagramState.mockResolvedValue(null);
    const none = await generateMetadata({
      params: Promise.resolve({ username: "acme", repo: "none" }),
    });
    expect(none.robots).toEqual({ index: false, follow: true });
    expect(none.description).toBe(
      "Interactive architecture diagram of acme/none: its main components, how they connect, and links to the source on GitHub.",
    );

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    getStoredDiagramState.mockRejectedValue(new Error("R2 timed out"));
    const failed = await generateMetadata({
      params: Promise.resolve({ username: "acme", repo: "flaky" }),
    });
    expect(failed.robots).toBeUndefined();
  });

  it("keeps a page its owner opted out of out of the index", async () => {
    getStoredDiagramState.mockResolvedValue(storedState);
    const metadata = await generateMetadata({
      params: Promise.resolve({ username: "romhackman", repo: "minimsys" }),
    });
    expect(metadata.robots).toEqual({ index: false, follow: true });
  });

  it("redirects mixed-case pages before reading a diagram", async () => {
    await expect(
      Repo({ params: Promise.resolve({ username: "Acme", repo: "Demo" }) }),
    ).rejects.toThrow("redirect:/acme/demo");
    expect(getStoredDiagramState).not.toHaveBeenCalled();
  });

  it("keeps the initial diagram available without an additional client fetch", async () => {
    getStoredDiagramState.mockResolvedValue(storedState);
    const { client } = parts(
      await Repo({
        params: Promise.resolve({ username: "acme", repo: "demo" }),
      }),
    );

    expect(permanentRedirect).not.toHaveBeenCalled();
    expect(client.props.initialState).toBe(storedState);
    // A good page keeps the 6-hour lifetime. The three reads start
    // together, so a page nobody has opened waits on one round trip.
    expect(cachedReads).toEqual([
      { key: "related-shard-v1", revalidate: 21600 },
      { key: "architecture-hubs-index-v1", revalidate: 21600 },
    ]);
  });

  it("server-renders the explanation, components and connections as text", async () => {
    getStoredDiagramState.mockResolvedValue(storedState);
    const { client } = parts(
      await Repo({
        params: Promise.resolve({ username: "acme", repo: "demo" }),
      }),
    );
    const html = renderToStaticMarkup(<>{client.props.readout}</>);

    expect(html).toMatch(/How acme\/(<wbr\/>)?demo works/);
    expect(html).toContain("Demo is a small service that stores notes.");
    // Grouped components, linked to the diagram's own GitHub URL.
    expect(html).toContain(
      '<a href="https://github.com/acme/demo/blob/main/src/app.ts" target="_blank" rel="noopener noreferrer">App</a>',
    );
    expect(html).toContain("Handles requests");
    expect(html).toContain("Other components");
    expect(html).toContain("writes notes");
    expect(html).toContain('href="/acme/demo.md"');
    // Collapsed, not hidden: the lists sit in closed <details>.
    expect(html).not.toMatch(/display:\s*none|\shidden[=\s>]/);
    expect(html).toContain("Add a badge to your README");
    // No related shard for this repository: no line.
    expect(html).not.toContain("diagrams:");
  });

  it("distinguishes entry points with the same parent directory and filename", async () => {
    const paths = ["packages/web/src/index.ts", "packages/api/src/index.ts"];
    getStoredDiagramState.mockResolvedValue({
      ...storedState,
      diagram: "flowchart TD\n  node_app --> node_db",
      graph: {
        ...storedState.graph,
        nodes: storedState.graph.nodes.map((node, i) => ({
          ...node,
          path: paths[i],
        })),
      },
    });
    const { client } = parts(
      await Repo({
        params: Promise.resolve({ username: "acme", repo: "demo" }),
      }),
    );
    const html = renderToStaticMarkup(<>{client.props.readout}</>);
    const doc = new JSDOM(html).window.document;
    const files = Array.from(doc.querySelectorAll("a > code"), (file) => [
      file.textContent,
      file.closest("a")?.href,
    ]);
    expect(files).toEqual([
      [
        "web/src/index.ts",
        "https://github.com/acme/demo/blob/HEAD/packages/web/src/index.ts",
      ],
      [
        "api/src/index.ts",
        "https://github.com/acme/demo/blob/HEAD/packages/api/src/index.ts",
      ],
    ]);
  });

  it("caches a page briefly when the related shard cannot be read", async () => {
    getStoredDiagramState.mockResolvedValue(storedState);
    readRelatedShard.mockResolvedValueOnce(null);
    const { client } = parts(
      await Repo({
        params: Promise.resolve({ username: "acme", repo: "demo" }),
      }),
    );
    expect(renderToStaticMarkup(<>{client.props.readout}</>)).toContain(
      "Main entry points",
    );
    expect(cachedReads).toContainEqual({
      key: "repo-page-storage-failure",
      revalidate: 60,
    });
  });

  it("links a few public diagrams in the same language", async () => {
    getStoredDiagramState.mockResolvedValue(storedState);
    readRelatedShard.mockResolvedValueOnce({
      version: 1,
      updatedAt: "2026-11-09T00:00:00Z",
      repositories: {
        "acme/demo": {
          language: "TypeScript",
          repositories: ["vercel/next.js", "microsoft/vscode", "denoland/deno"],
        },
      },
    });
    const { client } = parts(
      await Repo({
        params: Promise.resolve({ username: "acme", repo: "demo" }),
      }),
    );
    const html = renderToStaticMarkup(<>{client.props.readout}</>);

    expect(html).toContain("More TypeScript diagrams</h3>");
    expect(html).toContain('<a href="/vercel/next.js">vercel/next.js</a>');
    expect(html).toContain('<a href="/denoland/deno">denoland/deno</a>');
  });

  it("links the line to the language's architecture examples and adds it to the breadcrumb", async () => {
    getStoredDiagramState.mockResolvedValue(storedState);
    readRelatedShard.mockResolvedValueOnce({
      version: 1,
      updatedAt: "2026-11-09T00:00:00Z",
      repositories: {
        "acme/demo": {
          language: "TypeScript",
          repositories: ["vercel/next.js", "microsoft/vscode", "denoland/deno"],
        },
      },
    });
    readHubIndex.mockResolvedValueOnce({
      version: 1,
      updatedAt: "2026-11-09T00:00:00Z",
      hubs: [
        {
          slug: "typescript",
          kind: "language",
          name: "TypeScript",
          total: 90,
          pages: 2,
          patterns: null,
          top: [],
        },
      ],
    });
    const { client, jsonLd } = parts(
      await Repo({
        params: Promise.resolve({ username: "acme", repo: "demo" }),
      }),
    );
    const html = renderToStaticMarkup(<>{client.props.readout}</>);

    expect(html).toContain(
      '<a href="/architecture-examples/typescript">More TypeScript diagrams</a></h3>',
    );
    const breadcrumb = jsonLd.props.data["@graph"][2] as {
      itemListElement: Array<{ position: number; name: string; item: string }>;
    };
    expect(breadcrumb.itemListElement).toEqual([
      {
        "@type": "ListItem",
        position: 1,
        name: "GitDiagram",
        item: "https://gitdiagram.com",
      },
      {
        "@type": "ListItem",
        position: 2,
        name: "TypeScript architecture examples",
        item: "https://gitdiagram.com/architecture-examples/typescript",
      },
      {
        "@type": "ListItem",
        position: 3,
        name: "acme/demo",
        item: "https://gitdiagram.com/acme/demo",
      },
    ]);
  });

  it("describes the page as a TechArticle about the repository", async () => {
    getStoredDiagramState.mockResolvedValue(storedState);
    const { jsonLd } = parts(
      await Repo({
        params: Promise.resolve({ username: "acme", repo: "demo" }),
      }),
    );
    const graph = jsonLd.props.data["@graph"];

    expect(graph.map((node) => node["@type"])).toEqual([
      "TechArticle",
      "SoftwareSourceCode",
      "BreadcrumbList",
    ]);
    expect(graph[0]).toMatchObject({
      url: "https://gitdiagram.com/acme/demo",
      dateModified: "2026-09-19T00:00:00Z",
      about: { "@id": "https://gitdiagram.com/acme/demo#repository" },
    });
    expect(graph[1]).toMatchObject({
      codeRepository: "https://github.com/acme/demo",
    });
  });

  it("asks for the visitor's own diagram from the page when none is stored", async () => {
    const page = async () =>
      parts(
        await Repo({
          params: Promise.resolve({ username: "acme", repo: "demo" }),
        }),
      ).script;
    getStoredDiagramState.mockResolvedValue(null);
    expect(renderToStaticMarkup((await page())!)).toContain(
      "/api/diagram-state",
    );
    getStoredDiagramState.mockResolvedValue(storedState);
    expect(await page()).toBeUndefined();
  });

  it("falls back to loading on the client when storage fails, caching that page briefly", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    getStoredDiagramState.mockRejectedValue(new Error("R2 timed out"));
    const { client, jsonLd } = parts(
      await Repo({
        params: Promise.resolve({ username: "acme", repo: "demo" }),
      }),
    );

    expect(client.props.initialState).toBeNull();
    expect(client.props.readout).toBeUndefined();
    expect(jsonLd.props.data["@graph"][0]!["@type"]).toBe("WebPage");
    // The shortest revalidate read during a render sets the page's lifetime
    // (the related shard and hubs, read alongside, are long-lived).
    expect(cachedReads).toEqual([
      { key: "related-shard-v1", revalidate: 21600 },
      { key: "architecture-hubs-index-v1", revalidate: 21600 },
      { key: "repo-page-storage-failure", revalidate: 60 },
    ]);
    expect(JSON.parse(vi.mocked(console.error).mock.calls[0]![0])).toEqual({
      event: "repo_page.stored_state_failed",
      repository: "acme/demo",
      error: "R2 timed out",
    });
  });

  it("explains a copied /user/repo without reading storage", async () => {
    const page = await Repo({
      params: Promise.resolve({ username: "user", repo: "repo" }),
    });

    const [shown, ahead] = page.props.children;
    expect(shown.type).toBe(PlaceholderRepo);
    expect(shown.props).toEqual({ username: "user", repo: "repo" });
    // Its answer names the repository page's own code (browse fetches it
    // ahead for that), which is never drawn here.
    expect(ahead.type).toBe(CodeAhead);
    expect(ahead.props.children.type).toBe(RepoPageClient);
    expect(renderToStaticMarkup(ahead)).toBe("");
    expect(getStoredDiagramState).not.toHaveBeenCalled();
    expect(cachedReads).toEqual([]);
  });

  it("keeps the placeholder page out of search results", async () => {
    const metadata = await generateMetadata({
      params: Promise.resolve({ username: "owner", repo: "repo" }),
    });

    expect(metadata.robots).toEqual({ index: false, follow: true });
    expect(metadata.openGraph).toBeUndefined();
  });
});

describe("the page's read of its stored diagram", () => {
  const params = Promise.resolve({ username: "acme", repo: "demo" });
  const background = globalThis as { __openNextAls?: unknown };

  beforeEach(() => {
    vi.clearAllMocks();
    cachedReads.length = 0;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    delete background.__openNextAls;
  });

  it("is one storage read for the page and its metadata, with no token", async () => {
    getStoredDiagramState.mockResolvedValue(storedState);
    await inOneRequest(async () => {
      await generateMetadata({ params });
      await Repo({ params });
    });
    expect(getStoredDiagramState.mock.calls).toEqual([
      [{ username: "acme", repo: "demo" }],
    ]);
  });

  it("keeps the good page when it fails while the page is remade in the background", async () => {
    getStoredDiagramState.mockRejectedValue(new Error("R2 timed out"));
    background.__openNextAls = {
      getStore: () => ({ isISRRevalidation: true }),
    };
    await expect(Repo({ params })).rejects.toThrow("R2 timed out");
    await expect(generateMetadata({ params })).rejects.toThrow("R2 timed out");
  });

  it("answers a waiting visitor without it when it fails, for a minute", async () => {
    getStoredDiagramState.mockRejectedValue(new Error("R2 timed out"));
    background.__openNextAls = {
      getStore: () => ({ isISRRevalidation: false }),
    };
    const { client } = parts(await Repo({ params }));
    expect(client.props.initialState).toBeNull();
    expect(cachedReads).toContainEqual({
      key: "repo-page-storage-failure",
      revalidate: 60,
    });
  });
});
