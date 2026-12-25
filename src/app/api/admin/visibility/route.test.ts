import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  verifyAdminRequest: vi.fn(),
  getAiVisibility: vi.fn(),
  readAgentFetches: vi.fn(),
}));
vi.mock("~/server/admin/operator", () => ({
  verifyAdminRequest: mocks.verifyAdminRequest,
}));
vi.mock("~/server/visibility/ai-visibility", () => ({
  getAiVisibility: mocks.getAiVisibility,
}));
vi.mock("~/server/visibility/agent-fetch", () => ({
  readAgentFetches: mocks.readAgentFetches,
}));

import { GET } from "./route";

const call = () =>
  GET(new Request("https://gitdiagram.com/api/admin/visibility"));

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  mocks.verifyAdminRequest.mockResolvedValue(true);
  mocks.getAiVisibility.mockResolvedValue({ summaries: [], latest: null });
  mocks.readAgentFetches.mockResolvedValue([]);
});

describe("the admin visibility report", () => {
  it("tells AI answers that could not be read from none at all", async () => {
    expect(await (await call()).json()).toMatchObject({ summaries: [] });

    mocks.getAiVisibility.mockRejectedValueOnce(new Error("down"));
    const response = await call();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      summaries: null,
      latest: null,
      agents: [],
    });
  });

  it("answers 503 when neither part could be read", async () => {
    mocks.getAiVisibility.mockRejectedValueOnce(new Error("down"));
    mocks.readAgentFetches.mockRejectedValueOnce(new Error("down"));
    expect((await call()).status).toBe(503);
  });
});
