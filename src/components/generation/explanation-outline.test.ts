// @vitest-environment node
import { describe, expect, it } from "vitest";
import { explanationOutline, openingEnd } from "./explanation-outline";

const outline = [
  "1. **Purpose and workflow.** Flask is a WSGI framework: a server calls the app.",
  "",
  "2. **Components**",
  "",
  "**External boundary**",
  "- **HTTP Client** — **Path:** `null` (external); sends requests.",
  "- **Werkzeug** — **Path:** `null` (external dependency); routing primitives.",
  "- **Flask App** — **Path:** `src/flask/app.py`; the application.",
  "",
  "3. **Relationships**",
  "",
  "- **HTTP Client -> Flask App:** sends a request; `__call__` runs it.",
  "- **Flask App -> Werkzeug:** builds URL rules.",
  "",
  "4. **Coverage limits.** The excerpts omit most of dispatch.",
].join("\n");

describe("explanation outline", () => {
  it("turns outline numbering into headings and lists into rows", () => {
    const { blocks, notes } = explanationOutline(outline);
    expect(blocks.map((block) => block.kind)).toEqual([
      "heading",
      "paragraph",
      "heading",
      "subheading",
      "components",
      "heading",
      "relations",
      "heading",
      "paragraph",
    ]);
    expect(blocks[0]).toMatchObject({ text: "Purpose and workflow" });
    expect(blocks[1]).toMatchObject({
      text: "Flask is a WSGI framework: a server calls the app.",
    });
    const components = blocks[4]!;
    expect(components.kind === "components" && components.rows).toEqual([
      {
        name: "HTTP Client",
        path: null,
        external: "External",
        text: "sends requests.",
      },
      {
        name: "Werkzeug",
        path: null,
        external: "External dependency",
        text: "routing primitives.",
      },
      {
        name: "Flask App",
        path: "src/flask/app.py",
        external: null,
        text: "the application.",
      },
    ]);
    const relations = blocks[6]!;
    expect(relations.kind === "relations" && relations.rows[0]).toEqual({
      from: "HTTP Client",
      to: "Flask App",
      text: "sends a request; `__call__` runs it.",
    });
    expect(JSON.stringify(blocks)).not.toContain("null`");
    expect(notes).toEqual([]);
  });

  it("leaves out what the page lists and moves caveats to notes", () => {
    const { blocks, notes } = explanationOutline(outline, {
      structured: true,
      notes: true,
    });
    // Only the purpose is left: its lone heading goes too.
    expect(blocks).toEqual([
      expect.objectContaining({
        kind: "paragraph",
        text: "Flask is a WSGI framework: a server calls the app.",
      }),
    ]);
    expect(notes).toEqual([
      expect.objectContaining({
        kind: "paragraph",
        text: "The excerpts omit most of dispatch.",
      }),
    ]);
  });

  it("moves a caveat sentence out of a paragraph and keeps the rest", () => {
    const { blocks, notes } = explanationOutline(
      "FastAPI serves typed routes. The graph follows sampled excerpts; unsampled links are omitted.",
      { notes: true },
    );
    expect(blocks).toEqual([
      expect.objectContaining({ text: "FastAPI serves typed routes." }),
    ]);
    expect(notes).toEqual([
      expect.objectContaining({
        text: "The graph follows sampled excerpts; unsampled links are omitted.",
      }),
    ]);
  });

  it("holds back the rest of a long overview on a phone, not a short one", () => {
    const long = explanationOutline(
      [
        "#### Purpose",
        "A ".repeat(200),
        "#### Runtime",
        "- one `a.ts`",
        "#### Storage",
        "B ".repeat(200),
      ].join("\n"),
    ).blocks;
    expect(openingEnd(long)).toBe(4);
    expect(
      openingEnd(explanationOutline("Short. And done.").blocks),
    ).toBeNull();
  });
});
