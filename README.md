<h1 align="center">
  <a href="https://gitdiagram.com/"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/readme_logo_dark.png"><img alt="GitDiagram" src="./docs/readme_logo.png" width="349" height="73"></picture></a>
</h1>

Visualize any codebase: turn any public or private GitHub repository into an interactive architecture diagram, or watch it explained in a one-minute narrated video. AI agents can use it too, through the [MCP server](#use-gitdiagram-from-ai-agents) or the Markdown version of any diagram (`gitdiagram.com/owner/repo.md`).

**[Try GitDiagram →](https://gitdiagram.com/)** · Or replace `hub` with `diagram` in any GitHub repository URL.

<a href="https://gitdiagram.com/"><img alt="GitDiagram's home page: paste a repository and get its architecture diagram, here FastAPI's" src="./docs/readme_img.png"></a>

[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Ko-fi](https://img.shields.io/badge/Ko--fi-F16061.svg?logo=ko-fi&logoColor=white)](https://ko-fi.com/ahmedkhaleel2004)

<!-- sponsor:start -->

> **Ad space** · [Advertise your product here.](https://gitdiagram.com/advertise)

<!-- sponsor:end -->

## New: explainer videos

GitDiagram can now turn a repository into a narrated video of about a minute. The video starts with what the project is for and what people do with it, then shows briefly how its main parts fit together and one decision under the hood.

[![Watch GitDiagram explain itself in a minute](./docs/readme_video.jpg)](https://gitdiagram.com/ahmedkhaleel2004/gitdiagram/video)

- **[Watch the gallery →](https://gitdiagram.com/videos)** or add `/video` to any diagram URL, such as `gitdiagram.com/owner/repo/video`.
- **Download an MP4** in landscape or vertical (9:16), with captions burned in.
- **Making new videos is in early access.** Anyone can watch videos that already exist.

## What you get

- **One diagram of the whole repository**: its main parts (at most 34) in groups, with labeled connections.
- **Jump to the code** by clicking any component's linked file or directory.
- **A short written explanation** of how the parts work together, and for many repositories a narrated video.
- **Use private repositories** via **Private Repos** in the header: sign in with GitHub and pick which ones it may read, or use a GitHub token.
- **Export diagrams** as PNG or copy the Mermaid source.

It's free. New diagrams share a daily limit, and after that you can use your own OpenAI API key.

## How it works

GitDiagram reads the repository's source files (up to 8 MB of them, the ones most worth reading first) and works out which files use which. From that map and the README, an AI model writes the explanation and draws the main parts. GitDiagram then checks the arrows against the code, checks every linked path against the real repository, and turns the result into a Mermaid flowchart. A new diagram usually takes about 10 seconds. After that it's stored, so the next person gets it right away.

## What it's good and bad at

Use it for a first look at a codebase you don't know: a new job, an open source project you want to contribute to, a library you might adopt. It also gives you a first draft of a README diagram, and gives a coding agent a map.

- **It isn't a complete dependency graph.** It shows the main parts, so it leaves things out, and it can get a connection wrong. Check the code before you rely on an arrow.
- **It draws whole repositories.** In a big monorepo you get the top level, not one package.
- **It's a snapshot.** Press **Regenerate** after the code changes.
- **It only reads GitHub**, not GitLab, Bitbucket or code on your computer.

| If you want                                                        | Use                                                                                                             |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Every import in a JavaScript or TypeScript project, or rules in CI | [dependency-cruiser](https://github.com/sverweij/dependency-cruiser) or [Madge](https://github.com/pahen/madge) |
| Every import in a Python package                                   | [pydeps](https://github.com/thebjorn/pydeps)                                                                    |
| A written wiki you can ask questions                               | [DeepWiki](https://deepwiki.com)                                                                                |
| Exact search across many repositories                              | [Sourcegraph](https://sourcegraph.com)                                                                          |
| An architecture model you write and maintain                       | [Structurizr](https://structurizr.com) or [Mermaid](https://mermaid.js.org)                                     |
| One flow in code on your computer                                  | A coding agent, such as Claude Code or Codex                                                                    |

There's a [longer comparison](https://gitdiagram.com/best-codebase-visualization-tools), and a [guide to visualizing a codebase](https://gitdiagram.com/visualize-codebase).

## Add a diagram to your README

1. Open `gitdiagram.com/owner/repo` for your repository.
2. Choose **Export**, then **Copy Mermaid**.
3. Paste it into your README between a line with ` ```mermaid ` and a line with ` ``` `. GitHub draws it.
4. Cut it down to the parts a newcomer needs, and fix anything that's wrong.

Or choose **README picture** in the same menu for an image that updates whenever the diagram is regenerated. [More on README diagrams](https://gitdiagram.com/guides/readme-architecture-diagram).

## Use GitDiagram from AI agents

GitDiagram is a remote MCP server at `https://gitdiagram.com/mcp` (no key or sign-in). Agents can read a public repository's architecture explanation, components, connections and Mermaid source, search the stored diagrams, and get explainer videos.

[![Add to Claude](https://img.shields.io/badge/Claude-Add_connector-D97757?style=flat-square&logo=claude&logoColor=white)](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=GitDiagram&connectorUrl=https%3A%2F%2Fgitdiagram.com%2Fmcp)
[![Install in Cursor](https://img.shields.io/badge/Cursor-Install_Server-000000?style=flat-square&logo=cursor&logoColor=white)](https://cursor.com/link/mcp/install?name=gitdiagram&config=eyJ1cmwiOiJodHRwczovL2dpdGRpYWdyYW0uY29tL21jcCJ9)
[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_Server-0098FF?style=flat-square&logo=visualstudiocode&logoColor=white)](https://insiders.vscode.dev/redirect/mcp/install?name=gitdiagram&config=%7B%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fgitdiagram.com%2Fmcp%22%7D)
[![Install in VS Code Insiders](https://img.shields.io/badge/VS_Code_Insiders-Install_Server-24bfa5?style=flat-square&logo=visualstudiocode&logoColor=white)](https://insiders.vscode.dev/redirect/mcp/install?name=gitdiagram&config=%7B%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fgitdiagram.com%2Fmcp%22%7D&quality=insiders)

```bash
# Claude Code: the plugin adds the MCP server and a /gitdiagram skill
claude plugin marketplace add ahmedkhaleel2004/gitdiagram
claude plugin install gitdiagram@gitdiagram
# ...or just the MCP server
claude mcp add --transport http gitdiagram https://gitdiagram.com/mcp

# Codex
codex mcp add gitdiagram --url https://gitdiagram.com/mcp

# Gemini CLI
gemini extensions install https://github.com/ahmedkhaleel2004/gitdiagram

# GitHub Copilot CLI
copilot mcp add --transport http gitdiagram https://gitdiagram.com/mcp
```

In other clients (ChatGPT, Windsurf, Zed, LM Studio, Goose and more), add a remote MCP server with the URL `https://gitdiagram.com/mcp`. Then ask something like "how is fastapi/fastapi structured?".

## Run locally

Requires [Bun](https://bun.sh/), Cloudflare R2, a Redis-compatible HTTP endpoint, and an OpenAI or OpenRouter API key. See the [setup guide](docs/dev-setup.md) for prerequisites and configuration.

```bash
git clone https://github.com/ahmedkhaleel2004/gitdiagram.git
cd gitdiagram
bun install
cp .env.example .env
```

Fill in `.env` using the [configuration guide](docs/dev-setup.md#configure), then start the app:

```bash
bun run dev
```

Open [localhost:3000](http://localhost:3000).

Explainer videos are off by default. To turn them on, set `VIDEO_EXPLAINER_ENABLED=1`, `NEXT_PUBLIC_VIDEO_EXPLAINER=1`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `VIDEO_VERTEX_CREDENTIALS` (for the voice) in `.env`. See `.env.example` for the other video settings.

## Development

Built with Next.js, React, TypeScript, Tailwind CSS, and Mermaid. Videos use Claude or GPT for the script and scenes and Vertex AI (Gemini 3.8 Flash TTS) for the voice. Deployed on Cloudflare Workers.

- [Architecture](docs/architecture.md) — generation pipeline, storage, and API
- [Development guide](docs/dev-setup.md) — setup, checks, and deployment
- [Deployment recovery](docs/deployment-failover.md) — Railway/Docker fallback

Contributions are welcome. Open an issue or pull request with a focused description and [verification notes](docs/dev-setup.md#verify).

Inspired by [Romain Courtois](https://github.com/cyclotruc)'s [Gitingest](https://gitingest.com/).
