import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { HeaderClient } from "./header-client";

vi.mock("next/navigation", () => ({
  usePathname: () => "/support",
  useRouter: () => ({ prefetch: vi.fn() }),
}));

afterEach(() => vi.unstubAllGlobals());

it("closes the phone menu and frees the page when the phone is turned to a wide screen", async () => {
  let wide = false;
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return wide && query === "(min-width: 761px)";
    },
    addEventListener: (_type: string, listener: () => void) =>
      listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) =>
      listeners.delete(listener),
  }));
  vi.stubGlobal("scrollTo", vi.fn());
  await act(async () => {
    render(<HeaderClient starCount={Promise.resolve(null)} />);
  });

  fireEvent.click(screen.getByRole("button", { name: "Menu" }));
  expect(document.body.style.position).toBe("fixed");

  wide = true;
  act(() => listeners.forEach((listener) => listener()));

  expect(screen.getByRole("button", { name: "Menu" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  expect(document.body.style.position).toBe("");
});
