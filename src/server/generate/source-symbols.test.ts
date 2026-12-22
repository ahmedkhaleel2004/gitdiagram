import { describe, expect, it } from "vitest";
import { findUsedNames } from "./source-symbols";

const used = (
  files: Record<string, string>,
  references: Record<string, string[]>,
) => {
  const names = findUsedNames(new Map(Object.entries(files)), references);
  return Object.fromEntries(
    [...names].map(([path, targets]) => [path, Object.fromEntries(targets)]),
  );
};

describe("names used between files", () => {
  it("lists what a file really uses, not what it only imports", () => {
    expect(
      used(
        {
          "client.py":
            "from auth import BasicAuth, Digest\nfrom log import setup_log\nBasicAuth(user)\nread()",
          "auth.py": "class BasicAuth: ...\nclass Digest: ...\ndef read(): ...",
          "log.py": "def setup_log(): ...",
        },
        { "client.py": ["auth.py", "log.py"] },
      )["client.py"],
    ).toEqual({ "auth.py": "BasicAuth" });
  });

  it("finds a Go neighbour and a C function that need no import", () => {
    const references: Record<string, string[]> = {};
    used(
      {
        "gin.go": "package gin\nfunc New() { r := newRouter() }",
        "tree.go": "package gin\nfunc newRouter() *Router { return nil }",
        "other/tree.go": "package other\nfunc unrelated() {}",
        "src/main.c": "int main(void) {\n  compile_program(p);\n}",
        "src/compile.c": "int compile_program(char *p) {\n  return 0;\n}",
      },
      references,
    );
    expect(references["gin.go"]).toEqual(["tree.go"]);
    expect(references["src/main.c"]).toEqual(["src/compile.c"]);
    expect(references["tree.go"]).toEqual([]);
  });
});
