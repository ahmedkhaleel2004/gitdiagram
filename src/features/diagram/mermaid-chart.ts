import { withGitDiagramCredit } from "./mermaid-credit";

// Mermaid Chart's "save" link: the visitor signs in (or signs up) and the
// diagram is saved straight into their Mermaid Chart account. Built as
// Mermaid's own link, `/app/plugin/save?state=${serialized}&${params}`
// (mermaid-js/mermaid-live-editor@93ac6a0, src/lib/util/state.svelte.ts), where
// `serialized` is the live editor's "pako" state: the editor state as JSON,
// zlib-deflated, then base64url without padding (src/lib/util/serde.ts).
// Andy asked for the save link over the playground on December 5, 2026.
// The UTM tags are how Mermaid Chart counts the signups this button sends them.
const SAVE = "https://mermaid.ai/app/plugin/save";
const UTM = {
  utm_source: "gitdiagram",
  utm_medium: "edit_in_mermaid",
  utm_campaign: "gitdiagram_edit_button",
};

export async function mermaidSaveUrl(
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
  return `${SAVE}?state=pako:${base64Url(new Uint8Array(deflated))}&${new URLSearchParams(UTM)}`;
}

function base64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
