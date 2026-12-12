// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { canSendFeedback, feedbackEmail, sendVideoFeedback } from "./feedback";

const request = new Request("https://gitdiagram.com/api/video/feedback", {
  headers: {
    "x-vercel-ip-city": "San%20Francisco",
    "x-vercel-ip-country-region": "CA",
    "x-vercel-ip-country": "US",
    "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  },
});

const feedback = {
  owner: "acme",
  repo: "widgets",
  message: "Loved it.\nThe diagram scene was the best part.",
  duration: 64.2,
  createdAt: "2026-09-25T12:00:00.000Z",
  model: "Claude Opus 5.5",
};

describe("feedbackEmail", () => {
  it("leads with the message, then says which video, moment and place", () => {
    const { subject, text } = feedbackEmail(
      { ...feedback, at: 42.4, email: "dev@example.com" },
      request,
    );
    expect(subject).toBe(
      "Video feedback on acme/widgets: Loved it. The diagram scene was the best part.",
    );
    expect(text.split("\n")).toEqual([
      "Loved it.",
      "The diagram scene was the best part.",
      "",
      "—",
      "Video: https://gitdiagram.com/acme/widgets/video",
      "Made 2026-09-25T12:00:00.000Z with Claude Opus 5.5",
      "Sent at 0:42 of 1:04",
      "From: San Francisco, CA, US · desktop",
      "Reply to: dev@example.com",
    ]);
  });

  it("shortens a long subject and says when there is no reply address", () => {
    const { subject, text } = feedbackEmail(
      { ...feedback, message: "x".repeat(200) },
      new Request("https://gitdiagram.com/"),
    );
    expect(subject).toBe(`Video feedback on acme/widgets: ${"x".repeat(60)}…`);
    expect(text).toContain("Length 1:04");
    expect(text).toContain("From: unknown place · mobile");
    expect(text).toContain("No email left");
  });
});

describe("Cloudflare video feedback", () => {
  const send = vi.fn();
  function setup() {
    vi.stubEnv("VIDEO_FEEDBACK_TO", "owner@example.com");
    vi.stubGlobal(Symbol.for("__cloudflare-context__"), {
      env: { VIDEO_FEEDBACK_EMAIL: { send } },
    });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    send.mockReset();
  });

  it("only allows a visitor's email in Reply-To", async () => {
    setup();
    send.mockResolvedValue({ messageId: "accepted" });
    const visitor = { ...feedback, email: "dev@example.com" };
    expect(await canSendFeedback(request)).toBe(true);
    await sendVideoFeedback(visitor, request);
    expect(send).toHaveBeenCalledWith({
      from: { name: "GitDiagram", email: "feedback@mail.gitdiagram.com" },
      to: "owner@example.com",
      replyTo: visitor.email,
      ...feedbackEmail(visitor, request),
    });
    await sendVideoFeedback(feedback, request);
    expect(send.mock.calls[1]?.[0]).not.toHaveProperty("replyTo");
  });

  it("hides and refuses delivery without both the binding and inbox", async () => {
    vi.stubEnv("VIDEO_FEEDBACK_TO", "owner@example.com");
    expect(await canSendFeedback(request)).toBe(false);
    setup();
    vi.stubEnv("VIDEO_FEEDBACK_TO", " ");
    expect(await canSendFeedback(request)).toBe(false);
    await expect(sendVideoFeedback(feedback, request)).rejects.toThrow(
      "not set up",
    );
    expect(send).not.toHaveBeenCalled();
  });

  it("does not report failure as success or log private provider details", async () => {
    setup();
    send.mockResolvedValueOnce({}).mockRejectedValueOnce({
      code: "E_SENDER_NOT_VERIFIED",
      message: "private@example.com",
    });
    await expect(sendVideoFeedback(feedback, request)).rejects.toThrow(
      /^Feedback delivery failed$/,
    );
    await expect(sendVideoFeedback(feedback, request)).rejects.toThrow(
      /^Feedback delivery failed \(E_SENDER_NOT_VERIFIED\)$/,
    );
  });
});
