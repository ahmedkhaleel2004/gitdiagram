# GitDiagram plugin

[GitDiagram](https://gitdiagram.com) turns any public GitHub repository into an interactive architecture diagram. This plugin connects your agent to GitDiagram's remote MCP server (`https://gitdiagram.com/mcp`, no key or sign-in) and adds four skills (`gitdiagram`, `repo-architecture`, `explainer-video` and `diagram-markdown`) so you can ask for a repository's architecture explanation, main components and their source paths, how they connect, its Mermaid source, its Markdown twin, or an explainer video, or search the diagrams GitDiagram has already made.

## Install

Agent-agnostic marketplace (Codex, ChatGPT desktop, and other hosts that read `.agents/plugins`):

```bash
codex plugin marketplace add ahmedkhaleel2004/gitdiagram
codex plugin add gitdiagram@gitdiagram
```

In Claude Code:

```bash
claude plugin marketplace add ahmedkhaleel2004/gitdiagram
claude plugin install gitdiagram@gitdiagram
```

Then ask something like "how is fastapi/fastapi structured?" or run `/gitdiagram vercel/next.js`.

## Skills

- `gitdiagram` — architecture explanation, components, connections and Mermaid via MCP (or `.md` fallback).
- `repo-architecture` — same tools when the user asks how a GitHub repo is structured or organized.
- `explainer-video` — narrated video link, length and transcript via `get_explainer_video`.
- `diagram-markdown` — fetch `https://gitdiagram.com/owner/repo.md` when MCP is unavailable or Markdown is wanted.

## Tools

- `get_repository_diagram`: the explanation, components, connections and Mermaid source of a public repository's diagram.
- `find_repository_diagrams`: find a project's exact `owner/repo` among GitDiagram's diagrams.
- `get_explainer_video`: the link and transcript of a repository's narrated explainer video, if one exists.

All tools are read-only. Privacy policy: https://gitdiagram.com/privacy. Support: ahmed@gitdiagram.com.
