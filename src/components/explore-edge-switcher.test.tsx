import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  ExploreEdgeSwitcher,
  useExploreEdge,
} from "~/components/explore-edge-switcher";

function Shown() {
  return <p data-testid="edge">{useExploreEdge()}</p>;
}

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("Explore's edges (?edge=)", () => {
  it("is the card unless the address asks for another", () => {
    render(<Shown />);
    expect(screen.getByTestId("edge")).toHaveTextContent("card");
  });

  it("follows ?edge= and ignores what it does not know", () => {
    window.history.replaceState(null, "", "/?edge=fade");
    const { unmount } = render(<Shown />);
    expect(screen.getByTestId("edge")).toHaveTextContent("fade");
    unmount();
    window.history.replaceState(null, "", "/?edge=nope");
    render(<Shown />);
    expect(screen.getByTestId("edge")).toHaveTextContent("card");
  });

  it("switches from the pill and keeps the pick in the address", async () => {
    render(
      <>
        <Shown />
        <ExploreEdgeSwitcher />
      </>,
    );
    // jsdom's host is not the live site: the pill shows.
    const fade = await screen.findByRole("radio", { name: /Full height/ });
    act(() => {
      fireEvent.click(fade);
    });
    expect(screen.getByTestId("edge")).toHaveTextContent("fade");
    expect(new URLSearchParams(window.location.search).get("edge")).toBe(
      "fade",
    );
    expect(fade).toHaveAttribute("aria-checked", "true");
  });
});
