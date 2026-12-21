import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  DiagramAge,
  GeneratedTime,
  InfoFacts,
  diagramAgeLabel,
} from "./diagram-metadata";

afterEach(cleanup);

it("reveals the local timestamp once without displaying a server format first", async () => {
  const date = new Date("2026-09-18T08:32:40Z");
  const element = <GeneratedTime date={date} />;
  const container = document.createElement("div");
  container.innerHTML = renderToString(element);
  document.body.append(container);
  const time = container.querySelector("time")!;
  expect(time.textContent).toBe("");
  expect(time.parentElement).toHaveAttribute("data-hydrated", "false");
  const recoverableError = vi.fn();
  let root!: ReturnType<typeof hydrateRoot>;
  await act(async () => {
    root = hydrateRoot(container, element, {
      onRecoverableError: recoverableError,
    });
  });
  expect(recoverableError).not.toHaveBeenCalled();
  expect(time.textContent).not.toBe("");
  expect(time.textContent).not.toContain("UTC");
  expect(time).toHaveAttribute("dateTime", date.toISOString());
  expect(time.parentElement).toHaveAttribute("data-hydrated", "true");
  await act(async () => root.unmount());
  container.remove();
});

it("labels a diagram age in plain words", () => {
  const now = new Date("2026-12-21T12:00:00Z");
  expect(diagramAgeLabel(new Date("2026-12-21T11:59:30Z"), now)).toBe(
    "Generated just now",
  );
  expect(diagramAgeLabel(new Date("2026-12-21T11:30:00Z"), now)).toBe(
    "Generated 30 minutes ago",
  );
  expect(diagramAgeLabel(new Date("2026-12-20T12:00:00Z"), now)).toBe(
    "Generated 1 day ago",
  );
  expect(diagramAgeLabel(new Date("2026-09-21T12:00:00Z"), now)).toBe(
    "Generated 3 months ago",
  );
  expect(diagramAgeLabel(new Date("2025-12-21T12:00:00Z"), now)).toBe(
    "Generated 1 year ago",
  );
  expect(diagramAgeLabel(new Date("not a date"), now)).toBeNull();
  expect(diagramAgeLabel(new Date("2027-01-01T12:00:00Z"), now)).toBeNull();
});

it("shows the diagram age with the exact generation time on hover", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
  try {
    const date = new Date("2026-09-21T12:00:00Z");
    render(<DiagramAge date={date} />);
    const time = screen.getByText("Generated 3 months ago");
    expect(time).toHaveAttribute("dateTime", date.toISOString());
    expect(time.getAttribute("title")).toContain("Generated Sep 21, 2026");
  } finally {
    vi.useRealTimers();
  }
});

it("shows no diagram age without a valid date", () => {
  const { container, rerender } = render(<DiagramAge />);
  expect(container).toBeEmptyDOMElement();
  rerender(<DiagramAge date={new Date("not a date")} />);
  expect(container).toBeEmptyDOMElement();
});

const audit = {
  sessionId: "s",
  status: "succeeded" as const,
  stage: "complete",
  provider: "openai",
  model: "gpt-6-luna",
  sourcePaths: ["a.py", "b.py", "c.py"],
  graph: null,
  graphAttempts: [],
  stageUsages: [],
  timeline: [],
  createdAt: "2026-12-08T02:05:03.331Z",
  updatedAt: "2026-12-08T02:05:16.379Z",
};
const cost = {
  kind: "actual" as const,
  approximate: false,
  amountUsd: 0.0026,
  display: "$0.0026 USD",
  pricingModel: "gpt-6-luna",
  usage: { inputTokens: 14534, outputTokens: 1858, totalTokens: 16392 },
};

it("shows the model, cost, time, files and tokens the audit records, in plain view", () => {
  render(<InfoFacts cost={cost} audit={audit} />);
  const fact = (label: string) =>
    screen.getByText(label, { selector: "dt" }).nextElementSibling;
  expect(fact("Model")).toHaveTextContent("GPT-6 Luna");
  expect(fact("Cost")).toHaveTextContent("$0.0026");
  expect(fact("Took")).toHaveTextContent("13 s");
  expect(fact("Source files")).toHaveTextContent("3");
  expect(fact("Tokens")).toHaveTextContent("16,392");
  expect(document.querySelector("details")).toBeNull();
});

it("marks an estimate and leaves out what the audit does not record", () => {
  render(
    <InfoFacts
      cost={{ ...cost, kind: "estimate", display: "$0.0071 USD" }}
      audit={{ ...audit, model: "", sourcePaths: undefined }}
    />,
  );
  expect(screen.queryByText("Model")).not.toBeInTheDocument();
  expect(screen.queryByText("Source files")).not.toBeInTheDocument();
  const value = screen.getByText("Cost", { selector: "dt" }).nextElementSibling;
  expect(value).toHaveTextContent("≈ $0.0071");
  expect(value).toHaveTextContent("Estimate");
});

it("shows nothing without a cost or an audit", () => {
  const { container } = render(<InfoFacts />);
  expect(container).toBeEmptyDOMElement();
});
