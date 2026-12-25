import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { TextPageDialogLink } from "./text-page-dialog";

const chunk = vi.hoisted(() => ({ missing: true }));

vi.mock("next/navigation", () => ({ usePathname: () => "/support" }));
vi.mock("./api-key-dialog", () => ({
  get ApiKeyDialog() {
    if (chunk.missing) throw new Error("Failed to load chunk");
    return function LoadedDialog() {
      return <div role="dialog">OpenAI key</div>;
    };
  },
}));

const rejections = vi.fn();

beforeEach(() => {
  chunk.missing = true;
  rejections.mockClear();
  process.on("unhandledRejection", rejections);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  process.off("unhandledRejection", rejections);
  vi.restoreAllMocks();
});

const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

// An unhandled rejection is what reloads the page (chunk-reload.ts): right
// for a press that needs the missing code, never for a pointer passing by.
it("leaves the page alone when the dialog can't load on hover or focus", async () => {
  render(<TextPageDialogLink dialog="openai-key">your key</TextPageDialogLink>);
  const words = screen.getByRole("button", { name: "your key" });
  fireEvent.pointerEnter(words);
  fireEvent.focus(words);

  await waitFor(() =>
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("ApiKeyDialog could not load"),
    ),
  );
  await settled();
  expect(rejections).not.toHaveBeenCalled();
});

it("lets a press that can't load the dialog reload the page, and be pressed again", async () => {
  render(<TextPageDialogLink dialog="openai-key">your key</TextPageDialogLink>);
  const words = screen.getByRole("button", { name: "your key" });
  fireEvent.click(words);
  await waitFor(() => expect(rejections).toHaveBeenCalledTimes(1));

  chunk.missing = false;
  fireEvent.click(words);
  expect(await screen.findByRole("dialog")).toBeVisible();
});
