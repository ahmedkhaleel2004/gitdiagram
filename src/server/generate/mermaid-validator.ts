import { JSDOM } from "jsdom";
import type mermaid from "mermaid";

interface MermaidValidationResult {
  valid: boolean;
  message?: string;
  line?: number;
  token?: string;
  expected?: string[];
}

const flowchartClickDirectivePattern =
  /^\s*click\s+[\w-]+\s+(?:(?:href\s+)?"[^"\n]*"|(?:call\s+)?[A-Za-z_$][\w$]*(?:\(\))?)(?:\s+"[^"\n]*")?(?:\s+_(?:blank|self|parent|top))?\s*$/;

let initialized = false;
let mermaidRuntime: typeof mermaid | null = null;
let serverDom: JSDOM | null = null;

type ServerGlobalWithDom = {
  document?: unknown;
  window?: unknown;
};

function getServerWindow() {
  if (serverDom) {
    return serverDom.window;
  }

  serverDom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://gitdiagram.local/",
  });
  return serverDom.window;
}

async function withServerDomGlobals<T>(callback: () => T | Promise<T>) {
  const runtimeWindow = getServerWindow();
  const serverGlobal = globalThis as unknown as ServerGlobalWithDom;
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

  serverGlobal.window = runtimeWindow;
  serverGlobal.document = runtimeWindow.document;

  try {
    return await callback();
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
}

async function ensureMermaidInitialized() {
  // Mermaid imports DOMPurify, whose default export binds to `window` during
  // module evaluation. Keep this import dynamic and run it only while the
  // standards-complete JSDOM globals are installed.
  mermaidRuntime ??= (await import("mermaid")).default;

  if (!initialized) {
    mermaidRuntime.initialize({
      startOnLoad: false,
      securityLevel: "loose",
    });
    initialized = true;
  }

  return mermaidRuntime;
}

function normalizeError(error: unknown): MermaidValidationResult {
  const candidate = error as {
    message?: string;
    hash?: {
      line?: number;
      token?: string;
      expected?: string[];
    };
  };

  return {
    valid: false,
    message: candidate?.message,
    line: candidate?.hash?.line,
    token: candidate?.hash?.token,
    expected: candidate?.hash?.expected,
  };
}

function buildServerParseDiagram(diagram: string): {
  diagram: string;
  issue?: MermaidValidationResult;
} {
  const lines = diagram.split("\n");
  const normalizedLines: string[] = [];

  for (const [index, line] of lines.entries()) {
    if (!line.trimStart().startsWith("click ")) {
      normalizedLines.push(line);
      continue;
    }

    if (!flowchartClickDirectivePattern.test(line)) {
      return {
        diagram,
        issue: {
          valid: false,
          message: "Mermaid click directive syntax is invalid.",
          line: index + 1,
          token: "click",
        },
      };
    }

    normalizedLines.push(
      "%% click directive omitted for server-side syntax validation %%",
    );
  }

  return { diagram: normalizedLines.join("\n") };
}

export async function validateMermaidSyntax(
  diagram: string,
): Promise<MermaidValidationResult> {
  const serverParseDiagram = buildServerParseDiagram(diagram);
  if (serverParseDiagram.issue) {
    return serverParseDiagram.issue;
  }

  try {
    return await withServerDomGlobals(async () => {
      const runtime = await ensureMermaidInitialized();
      await runtime.parse(serverParseDiagram.diagram);
      return { valid: true };
    });
  } catch (error) {
    return normalizeError(error);
  }
}
