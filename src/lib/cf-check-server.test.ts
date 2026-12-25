import { describe, expect, it } from "vitest";

import {
  LARGEST_SERVER_MB,
  serverScriptFaults,
} from "../../scripts/cf-check-server.mjs";

const START =
  "var server=await Promise.resolve().then(()=>init_index().then(()=>index_exports)),handler=server.handler;export{handler};";

describe("the Workers build's check of the server's script", () => {
  it("passes a script that starts from a microtask", () => {
    expect(serverScriptFaults("var a=1;" + START)).toEqual([]);
  });

  it("refuses one that starts from its own top level", () => {
    const faults = serverScriptFaults(
      "var handler2=await createMainHandler();export{handler2 as handler};",
    );
    expect(faults).toHaveLength(1);
    expect(faults[0]).toContain("microtask");
  });

  it("refuses one that carries a library only a browser runs", () => {
    const faults = serverScriptFaults(
      'var a="org.eclipse.elk.layered";' + START,
    );
    expect(faults).toHaveLength(1);
    expect(faults[0]).toContain("ELK");
  });

  it("refuses one that has grown past the limit", () => {
    const faults = serverScriptFaults(
      " ".repeat(LARGEST_SERVER_MB * 1e6) + START,
    );
    expect(faults).toHaveLength(1);
    expect(faults[0]).toContain("MB");
  });
});
