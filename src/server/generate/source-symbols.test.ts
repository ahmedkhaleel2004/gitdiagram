import { describe, expect, it } from "vitest";
import {
  createReferenceResolver,
  readWorkspacePackages,
} from "./source-references";
import { linkFiles, WEAK_LINK } from "./source-symbols";

/** Every link as "file -> target(name)". */
function linksOf(files: Record<string, string>) {
  const pathTypes = new Map<string, "blob" | "tree">();
  for (const path of Object.keys(files)) {
    pathTypes.set(path, "blob");
    const parts = path.split("/").slice(0, -1);
    parts.forEach((_, index) =>
      pathTypes.set(parts.slice(0, index + 1).join("/"), "tree"),
    );
  }
  const links = linkFiles(
    new Map(Object.entries(files)),
    createReferenceResolver(
      pathTypes,
      readWorkspacePackages(new Map(Object.entries(files))),
    ),
  );
  return Object.fromEntries(
    [...links].map(([path, list]) => [
      path,
      list.map(({ target, name }) => (name ? `${target}(${name})` : target)),
    ]),
  );
}

describe("links between files", () => {
  it("name what a file really uses, not what it only imports", () => {
    expect(
      linksOf({
        "client.py":
          "from auth import BasicAuth, Digest\nfrom log import setup_log\nBasicAuth(user)\nread()",
        "auth.py": "class BasicAuth: ...\nclass Digest: ...\ndef read(): ...",
        "log.py": "def setup_log(): ...",
      })["client.py"],
    ).toEqual(["auth.py(BasicAuth)", "log.py"]);
  });

  it("find a Go neighbour and a C function that need no import", () => {
    const links = linksOf({
      "gin.go": "package gin\nfunc New() { r := newRouter() }",
      "tree.go": "package gin\nfunc newRouter() *Router { return nil }",
      "other/tree.go": "package other\nfunc unrelated() {}",
      "src/main.c": "int main(void) {\n  compile_program(p);\n}",
      "src/compile.c": "int compile_program(char *p) {\n  return 0;\n}",
    });
    expect(links["gin.go"]).toEqual(["tree.go(newRouter)"]);
    expect(links["src/main.c"]).toEqual(["src/compile.c(compile_program)"]);
    expect(links["tree.go"]).toEqual([]);
  });

  it("find the file of a Go package that declares what is used from it", () => {
    const links = linksOf({
      "cmd/main.go":
        'package main\nimport (\n\t"example.com/app/proxy"\n\tcfg "example.com/app/config"\n)\nfunc main() { proxy.NewManager(cfg.Load()).Run() }',
      "proxy/manager.go": "package proxy\nfunc NewManager() {}",
      "proxy/worker.go": "package proxy\nfunc (w *Worker) Run() {}",
      "config/load.go": "package config\nfunc Load() {}",
      "config/types.go": "package config\ntype Options struct{}",
    });
    expect(links["cmd/main.go"]!.sort()).toEqual([
      "config/load.go(Load)",
      "proxy/manager.go(NewManager)",
    ]);
  });

  it("look behind a module that only hands things on", () => {
    const links = linksOf({
      "src/app.ts":
        'import { openStore } from "./store";\nexport const app = openStore();',
      "src/store/index.ts": 'export * from "./open";\nexport * from "./close";',
      "src/store/open.ts": "export function openStore() {}",
      "src/store/close.ts": "export function closeStore() {}",
    });
    expect(links["src/app.ts"]).toEqual(["src/store/open.ts(openStore)"]);
  });

  it("find a Ruby class by its file, and no name of the language itself", () => {
    const links = linksOf({
      "lib/client.rb": "class Client\n FeedManager.push\n Process.clock\nend",
      "lib/feed_manager.rb": "class FeedManager\nend",
      "lib/api.rb": "class Process\nend",
    });
    expect(links["lib/client.rb"]).toEqual([
      "lib/feed_manager.rb(FeedManager)",
    ]);
  });

  it("follow Dart imports, $lib and an app's own @/", () => {
    const links = linksOf({
      "lib/main.dart":
        "import 'package:shop/cart.dart';\nimport 'ui/home.dart';",
      "lib/cart.dart": "class Cart {}",
      "lib/ui/home.dart": "class Home {}",
      "src/routes/+page.svelte": 'import { load } from "$lib/data";',
      "src/lib/data.ts": "export const load = 1;",
      "apps/web/src/page.tsx": 'import { api } from "@/api";',
      "apps/web/src/api.ts": "export const api = 1;",
      "src/api.ts": "export const other = 1;",
    });
    expect(links["lib/main.dart"]).toEqual([
      "lib/cart.dart",
      "lib/ui/home.dart",
    ]);
    expect(links["src/routes/+page.svelte"]).toEqual(["src/lib/data.ts"]);
    expect(links["apps/web/src/page.tsx"]).toEqual(["apps/web/src/api.ts"]);
  });

  it("find a package of the workspace by the name its manifest gives it", () => {
    const links = linksOf({
      "packages/react-reconciler/package.json":
        '{ "name": "react-reconciler" }',
      "packages/react-reconciler/src/WorkLoop.js":
        "export function renderRoot() {}",
      "packages/react-dom/src/root.js":
        "import { renderRoot } from 'react-reconciler/src/WorkLoop';\nimport x from 'react';\nrenderRoot();",
      "staging/api/go.mod": "module k8s.io/api\n",
      "staging/api/core/types.go": "package core\nfunc NewPod() {}",
      "cmd/main.go":
        'package main\nimport "k8s.io/api/core"\nfunc main() { core.NewPod() }',
      "crates/ui/Cargo.toml": '[package]\nname = "gpui"\n',
      "crates/ui/src/window.rs": "pub fn open_window() {}",
      "crates/app/src/main.rs":
        "use gpui::open_window;\nfn main() { open_window(); }",
    });
    expect(links["packages/react-dom/src/root.js"]).toEqual([
      "packages/react-reconciler/src/WorkLoop.js(renderRoot)",
    ]);
    expect(links["cmd/main.go"]).toEqual(["staging/api/core/types.go(NewPod)"]);
    expect(links["crates/app/src/main.rs"]).toEqual([
      "crates/ui/src/window.rs(open_window)",
    ]);
  });

  it("follow a path from the folder a tsconfig calls the base", () => {
    expect(
      linksOf({
        "apps/web/pages/home.tsx":
          'import { Button } from "components/ui/Button";\nexport const Home = () => <Button />;',
        "apps/web/components/ui/Button.tsx":
          "export function Button() { return null; }",
      })["apps/web/pages/home.tsx"],
    ).toEqual(["apps/web/components/ui/Button.tsx(Button)"]);
  });

  it("name what a file is for, not what it looks up on the way", () => {
    expect(
      linksOf({
        "begin.js":
          "import { renderWithHooks, isHookCall, resetHookState } from './hooks';\nisHookCall(); resetHookState(); renderWithHooks();",
        "hooks.js":
          "export function renderWithHooks() {}\nexport function isHookCall() {}\nexport function resetHookState() {}",
      })["begin.js"],
    ).toEqual(["hooks.js(renderWithHooks)"]);
  });

  it("weigh a telling call above a name anyone could use", () => {
    const files = new Map([
      ["a.py", "from b import renderInvoice\nrenderInvoice()"],
      ["b.py", "def renderInvoice(): ..."],
      ["c.py", "import d\nd.stop.now"],
      ["d.py", "def stop(): ..."],
    ]);
    const links = linkFiles(
      files,
      createReferenceResolver(
        new Map([...files.keys()].map((p) => [p, "blob"])),
      ),
    );
    expect(links.get("a.py")![0]!.weight).toBeGreaterThan(WEAK_LINK);
    expect(links.get("c.py")![0]!.weight).toBeLessThan(WEAK_LINK);
  });
});
