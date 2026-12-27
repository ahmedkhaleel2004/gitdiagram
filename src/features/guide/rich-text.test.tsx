// @vitest-environment node
import Link from "next/link";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { richText } from "./rich-text";

describe("richText", () => {
  it.each([
    ["/facebook/react", Link],
    ["/vercel/next.js", Link],
    ["/fastapi/fastapi.md", "a"],
    ["/llms.txt", "a"],
    ["https://github.com/vercel/next.js", "a"],
  ])("opens %s the right way", (href, type) => {
    const [link] = richText(`[label](${href})`) as [ReactElement];
    expect(link.type).toBe(type);
  });
});
