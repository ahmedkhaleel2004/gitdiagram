---
name: explainer-video
description: Get GitDiagram's narrated explainer video for a public GitHub repository - watch link, title, length and full narration transcript. Use when the user wants a video about a repo, something to watch or share instead of read, a spoken overview of what a project is for, or asks for an explainer / tour video (e.g. "is there a video of facebook/react?").
argument-hint: "[owner/repo or GitHub URL]"
---

# Explainer video with GitDiagram

Get the narrated explainer video for the GitHub repository the user named (`owner/repo` or a GitHub URL).

1. Resolve `owner/repo`. From a project name alone, call `find_repository_diagrams` on the `gitdiagram` MCP server first.
2. Call `get_explainer_video` with that repository. It is read-only: it never starts a new render.
3. Answer from the result: title, length, watch link (`https://gitdiagram.com/owner/repo/video`), and a short summary of the narration transcript. Offer the gallery at `https://gitdiagram.com/videos` when they want more examples.
4. If no video exists yet, say so plainly and share the page link from the result. Making new videos may be limited by the live site; do not invent a transcript.

If the `gitdiagram` MCP tools are unavailable, open `https://gitdiagram.com/owner/repo/video` for the user and note that the MCP tool returns the transcript when connected.

Public repositories only. The video is AI-generated narration over the stored architecture, so treat details as an overview and check the code for anything that must be exact.
