import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { readyLazy } from "./ready-lazy";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("shows feedback on first paint, retries a failed import on reopen and reuses the loaded player", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  function LoadedPlayer({ repo }: { repo: string }) {
    return <p>{repo}</p>;
  }
  const load = vi
    .fn(async () => LoadedPlayer)
    .mockRejectedValueOnce(new Error("offline"));
  const Player = readyLazy(load, "Player", (failed) => (
    <p>{failed ? "Reopen to retry" : "Loading video"}</p>
  ));
  const first = render(<Player repo="first" />);
  expect(screen.getByText("Loading video")).toBeVisible();
  expect(await screen.findByText("Reopen to retry")).toBeVisible();
  expect(error).toHaveBeenCalledWith(expect.stringContaining("offline"));
  first.unmount();
  const second = render(<Player repo="second" />);
  expect(await screen.findByText("second")).toBeVisible();
  second.unmount();
  render(<Player repo="third" />);
  expect(screen.getByText("third")).toBeVisible();
  expect(load).toHaveBeenCalledTimes(2);
});
