// @vitest-environment node
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  readVideoArtifact: vi.fn(),
  publicVideoArtifact: vi.fn((artifact: Record<string, unknown>) => ({
    ...artifact,
    stats: {
      ...((artifact.stats as Record<string, unknown> | undefined) ?? {}),
      plannerCostUsd: null,
      inputTokens: null,
      outputTokens: null,
    },
  })),
  renderStamp: vi.fn(),
  hasRender: vi.fn(),
}));

const cachedReads = vi.hoisted(
  () => [] as Array<{ key: string; revalidate: number }>,
);
vi.mock("server-only", () => ({}));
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
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("not found");
  }),
  permanentRedirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
vi.mock("~/server/explainer/store", () => store);
vi.mock("~/server/explainer/cache", () => ({
  videoSummaryTag: (username: string, repo: string) => `${username}/${repo}`,
}));
vi.mock("~/server/explainer/config", () => ({
  isVideoExplainerEnabled: () => true,
}));
vi.mock("./video-watch-page-client", () => ({ default: () => null }));
const diagramState = vi.hoisted(() => ({
  readPublicDiagramState: vi.fn(),
}));
vi.mock("~/server/storage/public-diagram-state", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ...diagramState,
}));

import { ENGINE_VERSION } from "~/features/explainer/engine";
import VideoWatchPage, { generateMetadata, revalidate } from "./page";

const params = Promise.resolve({ username: "acme", repo: "demo" });

const artifact = {
  createdAt: "2026-09-24T00:00:00.000Z",
  meta: { owner: "acme", repo: "demo" },
  timing: { DURATION: 61.6 },
  plan: {
    beats: [
      { narration: "Demo draws diagrams." },
      { narration: "It reads the code first." },
      { narration: "Later." },
    ],
  },
};

/** What the page's ld+json script holds, as it is sent. */
async function structuredData() {
  const page = (await VideoWatchPage({ params })) as ReactElement<{
    children: ReactElement[];
  }>;
  const html = renderToStaticMarkup(page.props.children[0]);
  const [, data] =
    /^<script type="application\/ld\+json">(.*)<\/script>$/s.exec(html) ?? [];
  return data!;
}

beforeEach(() => {
  vi.clearAllMocks();
  store.readVideoArtifact.mockResolvedValue(null);
  store.renderStamp.mockResolvedValue(1234);
  store.hasRender.mockResolvedValue(true);
  diagramState.readPublicDiagramState.mockResolvedValue({
    state: null,
    failed: false,
  });
});

describe("video watch page without a video", () => {
  it("keeps the page out of search and does not promise a video", async () => {
    const metadata = await generateMetadata({ params });
    expect(metadata.robots).toEqual({ index: false, follow: true });
    expect(metadata.title).toBe("Video tour of acme/demo | GitDiagram");
    expect(metadata.openGraph).toMatchObject({ type: "website" });
    expect(metadata.openGraph).not.toHaveProperty("videos");
  });

  it("renders no structured data", async () => {
    const page = (await VideoWatchPage({ params })) as ReactElement<{
      children: ReactElement[];
    }>;
    const [ld] = page.props.children;
    expect(ld).toBeFalsy();
  });
});

describe("video watch page with a video", () => {
  beforeEach(() => store.readVideoArtifact.mockResolvedValue(artifact));

  it("shows Google the video only when it shows the repository", async () => {
    const robotsWith = async (stargazerCount: number, failed = false) => {
      diagramState.readPublicDiagramState.mockResolvedValue({
        state: failed ? null : { stargazerCount },
        failed,
      });
      return (await generateMetadata({ params })).robots;
    };
    expect(await robotsWith(12)).toMatchObject({
      index: true,
      googleBot: { index: false },
    });
    expect(await robotsWith(5_000)).toBeUndefined();
    // A failed read says nothing about the repository.
    expect(await robotsWith(0, true)).toBeUndefined();
  });

  it("previews the stored poster and MP4", async () => {
    diagramState.readPublicDiagramState.mockResolvedValue({
      state: { stargazerCount: 5_000 },
      failed: false,
    });
    const metadata = await generateMetadata({ params });
    expect(metadata.robots).toBeUndefined();
    expect(metadata.title).toBe(
      "Watch acme/demo, explained in a minute | GitDiagram",
    );
    expect(metadata.description).toBe(
      "Demo draws diagrams. It reads the code first.",
    );
    expect(metadata.openGraph).toMatchObject({
      type: "video.other",
      images: [
        {
          url: `https://gitdiagram.com/api/video/file?username=acme&repo=demo&format=poster&v=2026-09-24T00%3A00%3A00.000Z&e=${ENGINE_VERSION}&p=1234`,
        },
      ],
      videos: [
        {
          url: "https://gitdiagram.com/api/video/file?username=acme&repo=demo&format=landscape&v=2026-09-24T00%3A00%3A00.000Z",
        },
      ],
    });
  });

  it("spells the repository as GitHub does when its diagram knows", async () => {
    diagramState.readPublicDiagramState.mockResolvedValue({
      state: { githubName: "Acme/DemoKit" },
      failed: false,
    });
    const demo = Promise.resolve({ username: "acme", repo: "demokit" });
    const metadata = await generateMetadata({ params: demo });
    expect(metadata.title).toBe(
      "Watch Acme/DemoKit, explained in a minute | GitDiagram",
    );
    // The addresses stay lowercase.
    expect(metadata.alternates).toEqual({ canonical: "/acme/demokit/video" });
  });

  it("describes the video as a schema.org VideoObject", async () => {
    const data = JSON.parse(await structuredData()) as unknown;
    expect(data).toMatchObject({
      "@type": "VideoObject",
      uploadDate: "2026-09-24T00:00:00.000Z",
      duration: "PT62S",
      url: "https://gitdiagram.com/acme/demo/video",
      contentUrl: expect.stringContaining("format=landscape"),
      thumbnailUrl: [expect.stringContaining("format=poster")],
      // The whole narration: the film itself is drawn in the browser.
      transcript: "Demo draws diagrams. It reads the code first. Later.",
    });
  });

  it("escapes markup in narration inside the structured data", async () => {
    store.readVideoArtifact.mockResolvedValue({
      ...artifact,
      plan: { beats: [{ narration: "</script><script>alert(1)</script>" }] },
    });
    const data = await structuredData();
    expect(data).not.toContain("<");
    expect(JSON.parse(data)).toMatchObject({
      transcript: "</script><script>alert(1)</script>",
    });
  });
});

describe("the stored video's lookup", () => {
  const inBackground = (isISRRevalidation: boolean) =>
    vi.stubGlobal("__openNextAls", { getStore: () => ({ isISRRevalidation }) });
  const lifetimes = () => cachedReads.map((read) => read.revalidate);

  beforeEach(() => {
    cachedReads.length = 0;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is kept six hours, like the page", async () => {
    store.readVideoArtifact.mockResolvedValue(artifact);
    await generateMetadata({ params });
    expect(revalidate).toBe(21600);
    expect(lifetimes()).toEqual([21600]);
  });

  it("keeps a repository with no video out of search for as long", async () => {
    const metadata = await generateMetadata({ params });
    expect(metadata.robots).toEqual({ index: false, follow: true });
    expect(lifetimes()).toEqual([21600]);
  });

  it.each([
    ["the video", () => store.readVideoArtifact],
    ["its MP4", () => store.hasRender],
  ])(
    "never says noindex when reading %s fails, and keeps that for a minute",
    async (_what, read) => {
      inBackground(false);
      store.readVideoArtifact.mockResolvedValue(artifact);
      read().mockRejectedValue(new Error("R2 down"));

      const metadata = await generateMetadata({ params });
      expect(metadata.robots).toBeUndefined();
      expect(Math.min(...lifetimes())).toBe(60);

      cachedReads.length = 0;
      await expect(VideoWatchPage({ params })).resolves.toBeTruthy();
      expect(Math.min(...lifetimes())).toBe(60);
    },
  );

  it("keeps an opted-out repository out of search when the read fails", async () => {
    inBackground(false);
    store.readVideoArtifact.mockRejectedValue(new Error("R2 down"));
    const metadata = await generateMetadata({
      params: Promise.resolve({ username: "romhackman", repo: "minimsys" }),
    });
    expect(metadata.robots).toEqual({ index: false, follow: true });
  });

  it("keeps the good page when it fails remaking one in the background", async () => {
    inBackground(true);
    store.readVideoArtifact.mockRejectedValue(new Error("R2 down"));
    await expect(VideoWatchPage({ params })).rejects.toThrow("R2 down");
    await expect(generateMetadata({ params })).rejects.toThrow("R2 down");
  });
});
