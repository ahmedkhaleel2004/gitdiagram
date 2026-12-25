// @vitest-environment node
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  markdownSponsorCampaign: vi.fn(),
}));
vi.mock("./sponsor-campaign", () => ({
  markdownSponsorCampaign: mocks.markdownSponsorCampaign,
}));

import { proxyDecision } from "./proxy-rules";

describe("the Markdown twin while a sponsor has the placement", () => {
  it("is routed to that campaign's copy, picked for the lowercase page", () => {
    mocks.markdownSponsorCampaign.mockReturnValue({ id: "acme-2027-01" });
    expect(
      proxyDecision("GET", "/acme/demo.md", new Headers(), 1234).decision,
    ).toEqual({
      action: "rewrite",
      pathname: "/acme/demo/llms.txt/acme-2027-01",
    });
    expect(mocks.markdownSponsorCampaign).toHaveBeenCalledWith(
      "/acme/demo",
      1234,
    );
    expect(
      proxyDecision(
        "GET",
        "/acme/demo",
        new Headers({ accept: "text/markdown" }),
      ).decision,
    ).toEqual({
      action: "rewrite",
      pathname: "/acme/demo/llms.txt/acme-2027-01",
    });
  });

  it("is the plain copy once no campaign has it", () => {
    mocks.markdownSponsorCampaign.mockReturnValue(undefined);
    expect(
      proxyDecision("GET", "/acme/demo.md", new Headers()).decision,
    ).toEqual({ action: "rewrite", pathname: "/acme/demo/llms.txt" });
  });

  // Only a repository's Markdown has a route per campaign. A new section of
  // the site with its own Markdown pages must be named in proxy-rules.ts.
  const app = join(process.cwd(), "src/app");
  const folders = (path: string) =>
    readdirSync(join(app, path), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  const sections = folders("").filter(
    (name) =>
      !name.startsWith("[") &&
      folders(name).some(
        (page) =>
          page.startsWith("[") &&
          existsSync(join(app, name, page, "llms.txt/route.ts")),
      ),
  );

  it("finds the site's own sections with Markdown pages", () => {
    expect(sections).toEqual(
      expect.arrayContaining(["architecture-examples", "compare", "guides"]),
    );
  });

  it.each(sections)("leaves the site's own /%s pages without one", (name) => {
    mocks.markdownSponsorCampaign.mockReturnValue({ id: "acme-2027-01" });
    const plain = { action: "rewrite", pathname: `/${name}/page/llms.txt` };
    expect(
      proxyDecision("GET", `/${name}/page.md`, new Headers()).decision,
    ).toEqual(plain);
    expect(
      proxyDecision(
        "GET",
        `/${name}/page`,
        new Headers({ accept: "text/markdown" }),
      ).decision,
    ).toEqual(plain);
  });
});
