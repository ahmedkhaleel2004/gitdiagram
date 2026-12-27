import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "./dialog";

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <input
        aria-label="Repository"
        onKeyDown={(event) => {
          if (event.key === "Enter") setOpen(true);
        }}
      />
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Sheet</DialogTitle>
          <input aria-label="Key" />
        </DialogContent>
      </Dialog>
    </>
  );
}

function setPointer(coarse: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: coarse && query.includes("coarse"),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

describe("Dialog", () => {
  let scrollY = 0;

  beforeEach(() => {
    scrollY = 0;
    Object.defineProperty(window, "scrollY", {
      configurable: true,
      get: () => scrollY,
    });
    window.scrollTo = vi.fn((options?: ScrollToOptions | number) => {
      if (typeof options === "object") scrollY = options.top ?? scrollY;
    }) as unknown as typeof window.scrollTo;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("does not hand focus back to a text field on a touch screen", async () => {
    setPointer(true);
    render(<Harness />);
    const field = screen.getByLabelText("Repository");
    field.focus();
    fireEvent.keyDown(field, { key: "Enter" });
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(document.activeElement).not.toBe(field);
  });

  it("hands focus back to a key that opened it on a touch screen", async () => {
    setPointer(true);
    render(<Harness />);
    const open = screen.getByRole("button", { name: "Open" });
    open.focus();
    fireEvent.click(open);
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.activeElement).toBe(open));
  });

  it("puts the page back where it was when it closes", async () => {
    setPointer(true);
    render(<Harness />);
    const open = screen.getByRole("button", { name: "Open" });
    open.focus();
    fireEvent.click(open);
    await screen.findByRole("dialog");

    // A keyboard inside the sheet scrolled the page underneath.
    scrollY = 640;
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    await waitFor(() =>
      expect(window.scrollTo).toHaveBeenCalledWith(
        expect.objectContaining({ top: 0 }),
      ),
    );
    expect(scrollY).toBe(0);
  });

  it("says there is more below before anyone scrolls", async () => {
    setPointer(true);
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(900);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(500);
    // As in a browser: the first report comes on its own, after layout.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly report: () => void) {}
        observe() {
          queueMicrotask(this.report);
        }
        disconnect() {}
      },
    );
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));

    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog).toHaveAttribute("data-more"));
  });
});
