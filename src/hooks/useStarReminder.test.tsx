import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ANALYTICS_EVENT } from "~/lib/analytics-event";

const toast = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast }));

import { useStarReminder } from "./useStarReminder";

describe("useStarReminder", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    toast.mockReset();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("asks once, shortly after an export or a copy", () => {
    renderHook(() => useStarReminder());
    act(() => {
      window.dispatchEvent(
        new CustomEvent(ANALYTICS_EVENT, {
          detail: { name: "diagram_shared" },
        }),
      );
      vi.advanceTimersByTime(2_000);
    });
    expect(toast).toHaveBeenCalledOnce();
    expect(localStorage.getItem("hasShownStarReminder")).toBe("true");
    act(() => {
      window.dispatchEvent(
        new CustomEvent(ANALYTICS_EVENT, {
          detail: { name: "diagram_shared" },
        }),
      );
      vi.advanceTimersByTime(2_000);
    });
    expect(toast).toHaveBeenCalledOnce();
  });

  it("waits while the diagram is where the toast would land", async () => {
    const canvas = document.createElement("div");
    canvas.setAttribute("data-diagram-viewer", "");
    let box = { left: 0, right: 1024, top: 100, bottom: 768 };
    canvas.getBoundingClientRect = () =>
      ({
        ...box,
        width: box.right - box.left,
        height: box.bottom - box.top,
      }) as DOMRect;
    document.body.appendChild(canvas);
    renderHook(() => useStarReminder());
    act(() => {
      window.dispatchEvent(
        new CustomEvent(ANALYTICS_EVENT, {
          detail: { name: "diagram_shared" },
        }),
      );
      vi.advanceTimersByTime(5_000);
    });
    expect(toast).not.toHaveBeenCalled();
    // Scrolled up out of the corner: it asks now.
    box = { left: 0, right: 1024, top: -600, bottom: 300 };
    act(() => {
      window.dispatchEvent(new Event("scroll"));
      vi.advanceTimersByTime(2_000);
    });
    expect(toast).toHaveBeenCalledOnce();
    canvas.remove();
  });

  it("asks after a file is opened from the diagram", () => {
    renderHook(() => useStarReminder());
    const link = document.createElement("a");
    link.href = "https://github.com/acme/demo/blob/main/api.ts";
    document.body.appendChild(link);
    act(() => {
      link.click();
      vi.advanceTimersByTime(2_000);
    });
    expect(toast).toHaveBeenCalledOnce();
    link.remove();
  });

  it.each(["preventDefault", "stopPropagation"] as const)(
    "never asks for a click the diagram cancelled (%s)",
    (cancel) => {
      renderHook(() => useStarReminder());
      const canvas = document.createElement("div");
      canvas.addEventListener("click", (event) => event[cancel](), true);
      const link = document.createElement("a");
      link.href = "https://github.com/acme/demo/blob/main/api.ts";
      canvas.appendChild(link);
      document.body.appendChild(canvas);
      act(() => {
        link.click();
        vi.advanceTimersByTime(2_000);
      });
      expect(toast).not.toHaveBeenCalled();
      canvas.remove();
    },
  );

  it("never asks for time spent exploring", () => {
    renderHook(() => useStarReminder());
    act(() => vi.advanceTimersByTime(180_000));
    expect(toast).not.toHaveBeenCalled();
  });

  it("stays quiet for someone it already asked", () => {
    localStorage.setItem("hasShownStarReminder", "true");
    renderHook(() => useStarReminder());
    act(() => {
      window.dispatchEvent(
        new CustomEvent(ANALYTICS_EVENT, {
          detail: { name: "diagram_shared" },
        }),
      );
      vi.advanceTimersByTime(2_000);
    });
    expect(toast).not.toHaveBeenCalled();
  });
});
