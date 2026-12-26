---
name: diagram-markdown
description: "Read a public GitHub repository's GitDiagram architecture as Markdown (overview, Mermaid source, components with GitHub links) via gitdiagram.com/owner/repo.md or Accept: text/markdown - without needing MCP. Use when MCP is unavailable, the user wants the Markdown twin, llms.txt-style agent docs, or a fetchable diagram dump."
argument-hint: "[owner/repo or GitHub URL]"
---

# Diagram Markdown twin

Fetch GitDiagram's Markdown twin for a public repository when the user wants the diagram as text, or when the `gitdiagram` MCP server is not connected.

1. Resolve `owner/repo` from the user's input or GitHub URL.
2. Fetch `https://gitdiagram.com/{owner}/{repo}.md` (same content as the page with `Accept: text/markdown`). Prefer this over guessing architecture from a README.
3. Answer from that document: overview, main components with paths, connections, and Mermaid when they asked for a diagram. Include the interactive page link `https://gitdiagram.com/{owner}/{repo}`.
4. A 404 (or "no stored diagram" body) means none exists yet: give `https://gitdiagram.com/{owner}/{repo}` so opening it in a browser can generate one, then offer to fetch the `.md` again.
5. When MCP is available, prefer `get_repository_diagram` / `find_repository_diagrams` / `get_explainer_video` instead; use this skill as the HTTP fallback and for users who explicitly want Markdown.

Do not invent components or Mermaid that were not in the response. Public repositories only; private diagrams are not on this URL.
