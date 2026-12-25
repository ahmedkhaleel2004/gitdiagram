// @vitest-environment node
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";

import { withGitDiagramCredit } from "~/features/diagram/mermaid-credit";
import { validateMermaidSyntax } from "~/server/generate/mermaid-validator";

describe("validateMermaidSyntax", () => {
  it("accepts the credit line Copy Mermaid puts on top", async () => {
    const result = await validateMermaidSyntax(
      withGitDiagramCredit(
        'flowchart TD\nA["API"]-->B\nclick A "https://github.com/acme/demo"',
        "acme/demo",
      ),
    );
    expect(result.valid).toBe(true);
  });

  it("rejects invalid Mermaid flowchart syntax", async () => {
    const result = await validateMermaidSyntax("flowchart TD\nA-=>B");
    expect(result.valid).toBe(false);
    expect(result.message).toBeTruthy();
  });

  it("rejects malformed click directives", async () => {
    const result = await validateMermaidSyntax("flowchart TD\nA-->B\nclick A");
    expect(result).toMatchObject({
      valid: false,
      line: 3,
      token: "click",
    });
  });

  it("does not leak fake browser globals into the server runtime", async () => {
    const serverGlobal = globalThis as unknown as {
      document?: unknown;
      window?: unknown;
    };
    const hadWindow = Object.prototype.hasOwnProperty.call(
      serverGlobal,
      "window",
    );
    const hadDocument = Object.prototype.hasOwnProperty.call(
      serverGlobal,
      "document",
    );
    const previousWindow = serverGlobal.window;
    const previousDocument = serverGlobal.document;

    Reflect.deleteProperty(serverGlobal, "window");
    Reflect.deleteProperty(serverGlobal, "document");

    try {
      const result = await validateMermaidSyntax("flowchart TD\nA-->B");

      expect(result.valid).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(serverGlobal, "window")).toBe(
        false,
      );
      expect(
        Object.prototype.hasOwnProperty.call(serverGlobal, "document"),
      ).toBe(false);
    } finally {
      if (hadWindow) {
        serverGlobal.window = previousWindow;
      }
      if (hadDocument) {
        serverGlobal.document = previousDocument;
      }
    }
  });

  it("restores existing browser globals after success and failure", async () => {
    const serverGlobal = globalThis as unknown as {
      document?: unknown;
      window?: unknown;
    };
    const hadWindow = Object.prototype.hasOwnProperty.call(
      serverGlobal,
      "window",
    );
    const hadDocument = Object.prototype.hasOwnProperty.call(
      serverGlobal,
      "document",
    );
    const previousWindow = serverGlobal.window;
    const previousDocument = serverGlobal.document;
    const { window } = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "https://existing.example/",
    });

    serverGlobal.window = window;
    serverGlobal.document = window.document;

    try {
      const valid = await validateMermaidSyntax("flowchart TD\nA-->B");
      const invalid = await validateMermaidSyntax("flowchart TD\nA-=>B");

      expect(valid.valid).toBe(true);
      expect(invalid.valid).toBe(false);
      expect(serverGlobal.window).toBe(window);
      expect(serverGlobal.document).toBe(window.document);
    } finally {
      if (hadWindow) {
        serverGlobal.window = previousWindow;
      } else {
        Reflect.deleteProperty(serverGlobal, "window");
      }

      if (hadDocument) {
        serverGlobal.document = previousDocument;
      } else {
        Reflect.deleteProperty(serverGlobal, "document");
      }
    }
  });
});
