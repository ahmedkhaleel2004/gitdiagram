import { describe, expect, it } from "vitest";
import type { RepositoryPathType } from "./github";
import {
  createReferenceResolver,
  MAX_REFERENCES_PER_FILE,
  readWorkspacePackages,
} from "./source-references";

function tree(
  files: string[],
  folders: string[] = [],
  packages?: ReadonlyMap<string, string>,
) {
  const types = new Map<string, RepositoryPathType>();
  for (const folder of folders) types.set(folder, "tree");
  for (const file of files) {
    const parts = file.split("/");
    for (let index = 1; index < parts.length; index++)
      types.set(parts.slice(0, index).join("/"), "tree");
    types.set(file, "blob");
  }
  return createReferenceResolver(types, packages);
}

describe("source references", () => {
  it("resolves JavaScript relative, extensionless, index, alias and ESM .js imports", () => {
    const resolve = tree([
      "src/app/page.tsx",
      "src/components/Editor.tsx",
      "src/components/index.ts",
      "src/lib/store.ts",
      "src/server/db.ts",
      "src/styles.css",
    ]);
    expect(
      resolve(
        "src/app/page.tsx",
        [
          'import { Editor } from "../components/Editor";',
          'import * as all from "../components";',
          'import { store } from "~/lib/store";',
          'export { db } from "@/server/db.js";',
          'import "../styles.css";',
          'import React from "react";',
          'const lazy = () => import("../lib/store");',
        ].join("\n"),
      ),
    ).toEqual([
      "src/components/Editor.tsx",
      "src/components/index.ts",
      "src/lib/store.ts",
      "src/server/db.ts",
      "src/styles.css",
    ]);
  });

  it("finds App.tsx behind an import of App.js, after App.ts", () => {
    const main = 'import { App } from "./App.js";';
    expect(tree(["src/main.tsx", "src/App.tsx"])("src/main.tsx", main)).toEqual(
      ["src/App.tsx"],
    );
    expect(
      tree(["src/main.tsx", "src/App.tsx", "src/App.ts"])("src/main.tsx", main),
    ).toEqual(["src/App.ts"]);
  });

  it("maps scoped workspace packages to their folder but never unscoped names", () => {
    const resolve = tree(
      ["packages/next/src/server.ts", "packages/server/src/index.ts"],
      ["packages/next", "packages/server"],
    );
    expect(
      resolve(
        "packages/next/src/server.ts",
        'import { initTRPC } from "@trpc/server";\nimport { headers } from "next/headers";',
      ),
    ).toEqual(["packages/server"]);
  });

  it("resolves Python relative, absolute and submodule imports", () => {
    const resolve = tree([
      "httpx/__init__.py",
      "httpx/_client.py",
      "httpx/_models.py",
      "httpx/_transports/__init__.py",
      "httpx/_transports/default.py",
      "src/pkg/service.py",
    ]);
    expect(
      resolve(
        "httpx/_client.py",
        [
          "from ._models import Request, Response",
          "from ._transports import default",
          "from ._transports.default import (\n    HTTPTransport,\n)",
          "import pkg.service",
          "import json",
        ].join("\n"),
      ),
    ).toEqual([
      "httpx/_models.py",
      "httpx/_transports/default.py",
      "src/pkg/service.py",
    ]);
  });

  it("reads a Python import list past its comments", () => {
    const resolve = tree(["p/a.py", "p/foo.py", "p/bar.py", "p/baz.py"]);
    expect(
      resolve(
        "p/a.py",
        "from . import (  # noqa\n  foo,  # noqa (unused)\n  bar,\n  # baz,\n)",
      ),
    ).toEqual(["p/foo.py", "p/bar.py"]);
  });

  it("resolves Python relative imports in a package that is the whole repository", () => {
    const resolve = tree(["__init__.py", "nodes.py", "web/server.py"]);
    expect(resolve("__init__.py", "from . import nodes")).toEqual(["nodes.py"]);
    expect(resolve("web/server.py", "from .. import nodes")).toEqual([
      "nodes.py",
    ]);
    expect(resolve("nodes.py", "from . import VERSION")).toEqual([
      "__init__.py",
    ]);
  });

  it("resolves Rust crate, super, self, brace groups and mod declarations", () => {
    const resolve = tree([
      "src/main.rs",
      "src/network/mod.rs",
      "src/network/proxy.rs",
      "src/network/canonical_url.rs",
      "src/network/cors.rs",
      "src/token/auth.rs",
      "src/config/config.rs",
    ]);
    expect(
      resolve(
        "src/network/proxy.rs",
        [
          "use crate::token::auth::validate;",
          "use crate::config::{config::load, self};",
          "use super::canonical_url::canonicalize;",
          "let x = crate::network::cors::apply(req);",
        ].join("\n"),
      ).sort(),
    ).toEqual([
      "src/config/config.rs",
      "src/network/canonical_url.rs",
      "src/network/cors.rs",
      "src/token/auth.rs",
    ]);
    expect(
      resolve("src/network/mod.rs", "pub mod proxy;\nmod cors;\n"),
    ).toEqual(["src/network/proxy.rs", "src/network/cors.rs"]);
  });

  it("resolves Go module imports to package folders, never the standard library", () => {
    const resolve = tree(
      ["cmd/api/main.go", "internal/store/store.go", "http/server.go"],
      ["internal/store", "http"],
    );
    expect(
      resolve(
        "cmd/api/main.go",
        'import (\n  "net/http"\n  "github.com/acme/app/internal/store"\n)\n',
      ),
    ).toEqual(["internal/store"]);
  });

  it("names class-per-file types only when the name is unique, ignoring comments", () => {
    const resolve = tree([
      "Program.cs",
      "SipBridge.cs",
      "SipVoiceAgent.cs",
      "OfficeBridge.cs",
      "Tui.cs",
      "e2e/Smoke/Program.cs",
    ]);
    expect(
      resolve(
        "SipBridge.cs",
        [
          "// OfficeBridge is not used here",
          "/* Program shows it */",
          "var agent = new SipVoiceAgent(config);",
          "Tui.Refresh();",
          "Program.Main();",
        ].join("\n"),
      ),
    ).toEqual(["SipVoiceAgent.cs", "Tui.cs"]);
  });

  it("resolves Java imports and same-package type names", () => {
    const resolve = tree([
      "src/main/java/com/acme/Api.java",
      "src/main/java/com/acme/store/Repo.java",
      "src/main/java/com/acme/Worker.java",
    ]);
    expect(
      resolve(
        "src/main/java/com/acme/Api.java",
        "import com.acme.store.Repo;\nclass Api { Worker worker; }",
      ),
    ).toEqual([
      "src/main/java/com/acme/store/Repo.java",
      "src/main/java/com/acme/Worker.java",
    ]);
  });

  it("resolves a C include to the source that implements it, or the header", () => {
    const resolve = tree([
      "src/main.c",
      "src/net/socket.c",
      "src/net/socket.h",
      "include/util.h",
    ]);
    const includes =
      '#include "net/socket.h"\n#include "util.h"\n#include <stdio.h>';
    expect(resolve("src/main.c", includes)).toEqual([
      "src/net/socket.c",
      "include/util.h",
    ]);
    // Its own header says nothing about another file.
    expect(resolve("src/net/socket.c", '#include "socket.h"')).toEqual([]);
  });

  it("ignores code that never runs in the product", () => {
    const rust = tree(["src/cors.rs", "src/count.rs", "src/state.rs"]);
    expect(
      rust(
        "src/cors.rs",
        "use crate::state::State;\n// crate::count::Counter\n#[cfg(test)]\nmod tests {\n  use crate::count::Counter;\n  fn t() { if a {} }\n}\nfn main() {}",
      ),
    ).toEqual(["src/state.rs"]);
    const python = tree(["app/a.py", "app/b.py", "app/c.py"]);
    expect(
      python(
        "app/a.py",
        "from .b import B\nif typing.TYPE_CHECKING:  # pragma\n    from .c import C\n\nprint(B)",
      ),
    ).toEqual(["app/b.py"]);
    const script = tree(["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"]);
    expect(
      script(
        "a.ts",
        'import type { B } from "./b";\nimport { type C } from "./c";\nimport { type X, d } from "./d";\nimport type from "./e";',
      ),
    ).toEqual(["d.ts", "e.ts"]);
  });

  it("resolves declared Rust modules, workspace crates, gem files and Next.js routes", () => {
    const rust = tree([
      "src/main.rs",
      "src/config/mod.rs",
      "src/config/config.rs",
      "src/tls.rs",
      "crates/searcher/src/lib.rs",
    ]);
    expect(
      rust(
        "src/main.rs",
        "mod config;\nmod tls;\nuse config::config::{AppConfig, load};\nuse tls::bind;\nuse grep_searcher::Searcher;\nuse tokio::fs;",
      ),
    ).toEqual([
      "src/config/config.rs",
      "src/tls.rs",
      "crates/searcher/src/lib.rs",
      "src/config/mod.rs",
    ]);
    const gem = tree(["lib/sidekiq/cli.rb", "lib/sidekiq/launcher.rb"]);
    expect(
      gem("lib/sidekiq/cli.rb", 'require "json"\nrequire "sidekiq/launcher"'),
    ).toEqual(["lib/sidekiq/launcher.rb"]);
    const next = tree(["src/app/page.tsx", "src/app/api/upload/route.ts"]);
    expect(
      next("src/app/page.tsx", "await fetch(`/api/upload?id=${id}`);"),
    ).toEqual(["src/app/api/upload/route.ts"]);
  });

  it("links a Rust workspace to the crate at the repository's root", () => {
    const packages = readWorkspacePackages(
      new Map([["Cargo.toml", '[package]\nname = "regex"\n']]),
    );
    const main = "use regex::Regex;\nfn main() { regex::escape(); }";
    const files = ["src/lib.rs", "cli/src/main.rs"];
    expect(tree(files, [], packages)("cli/src/main.rs", main)).toEqual(["src"]);
    // The crate itself is no reference, nor is a src/ that is not there.
    expect(tree(files, [], packages)("src/lib.rs", main)).toEqual([]);
    expect(
      tree(
        ["lib.rs", "cli/src/main.rs"],
        [],
        packages,
      )("cli/src/main.rs", main),
    ).toEqual([]);
  });

  it("follows a page's links, a document's and a script's", () => {
    const resolve = tree([
      "index.html",
      "pages/about.html",
      "js/main.js",
      "css/a b.css",
      "notes/one.md",
      "notes/two.md",
      "bin/run.sh",
      "bin/stop.sh",
    ]);
    expect(
      resolve(
        "index.html",
        '<a href="/pages/about"></a><a href="https://a.b/js/main.js"></a><script src="./js/main.js?v=2"></script><link href="css/a%20b.css"><a href="#top"></a>',
      ),
    ).toEqual(["pages/about.html", "js/main.js", "css/a b.css"]);
    expect(resolve("notes/one.md", "[next](two.md#part)")).toEqual([
      "notes/two.md",
    ]);
    expect(resolve("bin/run.sh", 'bash "./stop.sh" && ./missing.sh')).toEqual([
      "bin/stop.sh",
    ]);
  });

  it("follows the paths of Windows scripts", () => {
    const resolve = tree([
      "start.bat",
      "stop.bat",
      "scripts/build.ps1",
      "scripts/lib/log.ps1",
      "scripts/test.ps1",
    ]);
    expect(
      resolve(
        "start.bat",
        'call .\\stop.bat\npowershell -File "%~dp0scripts\\build.ps1"',
      ),
    ).toEqual(["stop.bat", "scripts/build.ps1"]);
    expect(
      resolve(
        "scripts/build.ps1",
        '. "$PSScriptRoot\\lib\\log.ps1"\n& $here\\test.ps1\n..\\stop.bat\n& C:\\lib\\log.ps1',
      ),
    ).toEqual(["scripts/lib/log.ps1", "scripts/test.ps1", "stop.bat"]);
    // Named from the repository's root instead of the script's own folder.
    for (const line of [
      '& "$RepoRoot\\scripts\\test.ps1"',
      "cd ..\npowershell scripts\\test.ps1",
      "call %ROOT%\\scripts\\test.ps1",
    ])
      expect(resolve("scripts/build.ps1", line)).toEqual(["scripts/test.ps1"]);
    expect(
      resolve("scripts/build.ps1", '. "$PSScriptRoot\\scripts\\test.ps1"'),
    ).toEqual([]);
  });

  it("never lists the file itself, paths outside the repository, or too many files", () => {
    const files = Array.from({ length: 60 }, (_, index) => `src/m${index}.ts`);
    const resolve = tree(["src/main.ts", ...files]);
    const text = [
      'import "./main";',
      'import "../../outside";',
      ...files.map((file) => `import "./${file.slice(4, -3)}";`),
    ].join("\n");
    const references = resolve("src/main.ts", text);
    expect(references).not.toContain("src/main.ts");
    expect(references).toHaveLength(MAX_REFERENCES_PER_FILE);
  });

  it("follows a Rust path whose generated name is as long as a file's can be", () => {
    const name = "a".repeat(251);
    const resolve = tree(["src/lib.rs", `src/${name}/mod.rs`]);
    expect(resolve("src/lib.rs", `use crate::${name}::Stream;`)).toEqual([
      `src/${name}/mod.rs`,
    ]);
  });
});
