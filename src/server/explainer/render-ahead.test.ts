import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VideoArtifact } from "~/features/explainer/types";

const mocks = vi.hoisted(() => ({ readAdmissionControls: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("~/server/admin/controls", () => ({
  readAdmissionControls: mocks.readAdmissionControls,
}));
vi.mock("~/server/explainer/limits", () => ({}));
vi.mock("~/server/explainer/run-journal", () => ({}));
vi.mock("~/server/storage/upstash", () => ({}));

import { askForRenderAhead, isSiteRequest } from "./render-ahead";

const artifact = {
  repository: "acme/widget",
  createdAt: "2026-09-24T08:06:45.297Z",
  meta: { owner: "Acme", repo: "Widget" },
} as unknown as VideoArtifact;
const fetchMock = vi.fn();
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "cron");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValue(new Response("{}", { status: 202 }));
  mocks.readAdmissionControls.mockResolvedValue({ mp4sAhead: true });
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchMock.mockReset();
});

describe("asking for a new video's MP4", () => {
  it("sends the exact version, as a request the render route takes from the site", async () => {
    await askForRenderAhead(artifact, "https://gitdiagram.com");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://gitdiagram.com/api/video/render");
    expect(JSON.parse(String(init.body))).toEqual({
      username: "Acme",
      repo: "Widget",
      format: "landscape",
      v: artifact.createdAt,
      ahead: true,
    });
    const request = new Request(url, init);
    expect(isSiteRequest(request)).toBe(true);
    vi.stubEnv("CRON_SECRET", "another");
    expect(isSiteRequest(request)).toBe(false);
    vi.stubEnv("CRON_SECRET", "");
    expect(isSiteRequest(request)).toBe(false);
  });

  it("wakes nothing while the dashboard's switch is off", async () => {
    mocks.readAdmissionControls.mockResolvedValue({ mp4sAhead: false });
    await askForRenderAhead(artifact, "https://gitdiagram.com");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("never throws, and logs one line for an ask that failed", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await askForRenderAhead(artifact, "https://gitdiagram.com");
    fetchMock.mockRejectedValueOnce(new Error("unreachable"));
    await askForRenderAhead(artifact, "https://gitdiagram.com");
    mocks.readAdmissionControls.mockRejectedValueOnce(new Error("Redis down"));
    await askForRenderAhead(artifact, "https://gitdiagram.com");
    expect(warn).toHaveBeenCalledTimes(3);
  });
});
