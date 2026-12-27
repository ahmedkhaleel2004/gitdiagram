// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  repositoryName,
  sameRepositoryName,
  titleStart,
} from "./repository-name";

describe("repositoryName", () => {
  it("spells the repository as GitHub does", () => {
    expect(
      repositoryName("microsoft", "typescript", "microsoft/TypeScript"),
    ).toEqual({ owner: "microsoft", repo: "TypeScript" });
    expect(
      repositoryName("guillaumesd", "chesskit", "GuillaumeSD/Chesskit"),
    ).toEqual({ owner: "GuillaumeSD", repo: "Chesskit" });
  });

  it("keeps the names given without a GitHub spelling of the same repository", () => {
    expect(repositoryName("acme", "demo")).toEqual({
      owner: "acme",
      repo: "demo",
    });
    expect(repositoryName("acme", "demo", null)).toEqual({
      owner: "acme",
      repo: "demo",
    });
    // A renamed repository: GitHub answers under the new name.
    expect(repositoryName("acme", "old-name", "Acme/NewName")).toEqual({
      owner: "acme",
      repo: "old-name",
    });
    expect(repositoryName("acme", "demo", "Acme/Demo/extra")).toEqual({
      owner: "acme",
      repo: "demo",
    });
  });
});

describe("sameRepositoryName", () => {
  it("keeps GitHub's spelling only for the repository asked for", () => {
    expect(
      sameRepositoryName("microsoft", "typescript", "microsoft/TypeScript"),
    ).toBe("microsoft/TypeScript");
    expect(sameRepositoryName("gleam-lang", "gleam", "gleam-lang/gleam")).toBe(
      "gleam-lang/gleam",
    );
    expect(sameRepositoryName("acme", "old", "acme/new")).toBeNull();
    expect(sameRepositoryName("acme", "demo", undefined)).toBeNull();
  });
});

describe("titleStart", () => {
  it("capitalises a name that is all lowercase", () => {
    expect(titleStart("gleam architecture diagram")).toBe(
      "Gleam architecture diagram",
    );
  });

  it("leaves an owner/repo path as written: it is an identifier", () => {
    expect(titleStart("gleam-lang/gleam, explained")).toBe(
      "gleam-lang/gleam, explained",
    );
    expect(titleStart("microsoft/TypeScript, explained")).toBe(
      "microsoft/TypeScript, explained",
    );
  });

  it("never changes a name's own casing", () => {
    expect(titleStart("eBPF architecture diagram")).toBe(
      "eBPF architecture diagram",
    );
    expect(titleStart("iOS-Samples architecture")).toBe(
      "iOS-Samples architecture",
    );
    expect(titleStart("TypeScript architecture")).toBe(
      "TypeScript architecture",
    );
    expect(titleStart("What is gleam?")).toBe("What is gleam?");
    expect(titleStart("3d-engine architecture")).toBe("3d-engine architecture");
  });
});
