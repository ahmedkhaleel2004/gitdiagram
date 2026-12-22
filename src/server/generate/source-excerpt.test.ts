import { describe, expect, it } from "vitest";
import { condenseSource, excerptSource, readNotebook } from "./source-excerpt";

describe("architecture excerpts", () => {
  it("preserves central service initialization that head/tail sampling loses", () => {
    const text = [
      "import AntManager;",
      ...Array.from({ length: 200 }, (_, i) => `// setup documentation ${i}`),
      "public void onCreate() {",
      "  manager = new AntManager(this);",
      "  manager.connect();",
      "}",
      ...Array.from({ length: 200 }, (_, i) => `// other documentation ${i}`),
    ].join("\n");
    const excerpt = excerptSource(text, 3000);
    expect(excerpt).toContain("manager = new AntManager(this);");
    expect(excerpt).toContain("manager.connect();");
    expect(excerpt).toContain("[...]");
    expect(excerpt.length).toBeLessThanOrEqual(3000);
  });
  it("retains small files exactly and bounds even a single oversized line", () => {
    expect(excerptSource("export const run = () => 1;", 100)).toBe(
      "export const run = () => 1;",
    );
    expect(excerptSource("x".repeat(10000), 500).length).toBeLessThanOrEqual(
      500,
    );
  });
  it("keeps downstream domain calls instead of spending all evidence on setup", () => {
    const text = [
      'import { prepare, generate, persist } from "./workflow";',
      "export async function POST(request) {",
      ...Array.from({ length: 100 }, (_, i) => `  await setup${i}();`),
      "  const inputs = await prepare(request);",
      ...Array.from({ length: 100 }, (_, i) => `  // setup details ${i}`),
      "  const graph = await generate(inputs);",
      ...Array.from({ length: 100 }, (_, i) => `  // validation details ${i}`),
      "  await persist(graph);",
      "}",
    ].join("\n");
    const excerpt = excerptSource(text, 2200);
    expect(excerpt).toContain("const graph = await generate(inputs);");
    expect(excerpt).toContain("await persist(graph);");
    expect(excerpt).toContain('generate, persist from "./workflow"');
    expect(excerpt.length).toBeLessThanOrEqual(2200);
  });
  it("retains a called alias's declared module without inventing an import path", () => {
    const text = [
      'import { generate as render, unused, type Settings } from "@domain/engine";',
      ...Array.from({ length: 150 }, (_, i) => `// setup ${i}`),
      "const graph = render(input);",
      ...Array.from({ length: 150 }, (_, i) => `// other details ${i}`),
    ].join("\n");
    const excerpt = excerptSource(text, 1700);
    expect(excerpt).toContain('render from "@domain/engine"');
    expect(excerpt).toContain("const graph = render(input);");
    expect(excerpt).not.toContain('unused from "@domain/engine"');
  });
  it("keeps imported UI integration boundaries expressed as JSX", () => {
    const text = [
      'import SharedSession from "./shared-session";',
      ...Array.from({ length: 200 }, (_, i) => `// other behavior ${i}`),
      "return <SharedSession document={document} />;",
      ...Array.from({ length: 200 }, (_, i) => `// remaining behavior ${i}`),
    ].join("\n");
    const excerpt = excerptSource(text, 1700);
    expect(excerpt).toContain('SharedSession from "./shared-session"');
    expect(excerpt).toContain("<SharedSession document={document} />");
  });

  it("drops comments, docstrings and blank lines, and nothing that runs", () => {
    expect(
      condenseSource(
        '"""One line."""\nimport os\n\n# a note\ndef run():\n    """Runs it.\n\n    Slowly.\n    """\n    url = "https://a.b"  # kept\n    return url\n',
        "run.py",
      ),
    ).toBe(
      '# One line.\nimport os\ndef run():\n    # Runs it.\n    url = "https://a.b"  # kept\n    return url',
    );
    expect(
      condenseSource(
        "/*\n * License\n */\n#include <a.h>\n\n// note\nint x = a / b; // kept\n",
        "a.c",
      ),
    ).toBe("#include <a.h>\nint x = a / b; // kept");
  });

  it("reads a notebook's code and headings, never its outputs", () => {
    const code = readNotebook(
      JSON.stringify({
        cells: [
          { cell_type: "markdown", source: ["## Load the data\n", "Words."] },
          {
            cell_type: "code",
            source: ["import pandas as pd\n", "df = pd.read_csv('a.csv')"],
            outputs: [{ data: { "image/png": "AAAA" } }],
          },
          { cell_type: "markdown", source: "Only words." },
        ],
      }),
    );
    expect(condenseSource(code, "a.ipynb")).toBe(
      "#! Load the data\nimport pandas as pd\ndf = pd.read_csv('a.csv')",
    );
    expect(() => readNotebook("not json")).toThrow();
  });

  it("keeps a page's links, ids and words without its styling", () => {
    expect(
      condenseSource(
        '<style>\n.a { color: red }\n</style>\n<div class="hero big">\n  <a class="btn" href="about.html">About</a>\n</div>\n<script src="js/main.js"></script>',
        "index.html",
      ),
    ).toBe(' <a href="about.html">About\n<script src="js/main.js"></script>');
  });

  it("keeps a document's headings, each with its first line", () => {
    expect(
      condenseSource(
        "# Git\n\nIntro.\n\nMore.\nEven more.\n## Branches\nA branch.\nDetails.",
        "git.md",
      ),
    ).toBe("# Git\nIntro.\nMore.\n## Branches\nA branch.");
  });
});
