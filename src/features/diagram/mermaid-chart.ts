import { withGitDiagramCredit } from "./export";

// Mermaid Chart's playground opens a diagram from its URL hash. The link is
// built as Mermaid's own "playground" link: `/play?${params}#${serialized}`
// (mermaid-js/mermaid-live-editor@93ac6a0, src/lib/util/state.svelte.ts), where
// `serialized` is the live editor's "pako" state: the editor state as JSON,
// zlib-deflated, then base64url without padding (src/lib/util/serde.ts).
// The UTM tags are how Mermaid Chart counts the signups this button sends them.
const PLAYGROUND = "https://mermaid.ai/play";
const UTM = {
  utm_source: "gitdiagram",
  utm_medium: "edit_in_mermaid",
  utm_campaign: "gitdiagram_edit_button",
};

export async function mermaidPlaygroundUrl(
  diagram: string,
  repository: string,
): Promise<string> {
  const state = {
    code: withGitDiagramCredit(diagram, repository),
    grid: true,
    mermaid: "{}",
    panZoom: true,
    rough: false,
    updateDiagram: true,
  };
  const json = new Response(JSON.stringify(state)).body;
  if (!json) throw new Error("Could not read the diagram state");
  const deflated = await new Response(
    json.pipeThrough(new CompressionStream("deflate")),
  ).arrayBuffer();
  return `${PLAYGROUND}?${new URLSearchParams(UTM)}#pako:${base64Url(new Uint8Array(deflated))}`;
}

function base64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
