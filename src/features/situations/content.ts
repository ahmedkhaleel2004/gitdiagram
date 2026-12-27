import type { CompareSource } from "~/features/compare/content";
import type { GuideQuestion, GuideTable } from "~/features/guide/content";
import type { SITUATION_SLUGS } from "./slugs";

// Situation guides (/guides/{slug}): pages built around a real moment when
// someone needs to understand a repository ("I just joined a team with a
// huge monorepo"), not around a keyword. Each answers its situation in the
// first paragraph, gives an honest workflow (other tools where they fit
// better), and shows a real stored diagram on gitdiagram.com. The situations
// come from the weekly AI prompt panel's misses and Search Console queries
// (report: reference/seo-2026-11-09/situation-pages.md on ahmed-vps).
//
// Text uses the guide's two inline marks: [label](href) links and `code`.
// Rendered as HTML, as Markdown (/guides/{slug}.md and /llms-full.txt) and
// as TechArticle + HowTo + FAQPage JSON-LD.

/** When every fact on these pages was last checked. Change only after rechecking. */
export const SITUATIONS_CHECKED = "2026-12-25";

interface SituationStep {
  name: string;
  text: string;
}

interface SituationSection {
  id: string;
  heading: string;
  paragraphs: string[];
  /** Follows the first paragraph. */
  table?: GuideTable;
}

interface SituationExample {
  /** A repository with a stored diagram on this site, as owner/repo (lowercase). */
  repo: string;
  heading: string;
  paragraphs: string[];
  /** A verbatim block (code, a command and its output). */
  code?: { caption: string; text: string };
  /** Show the diagram with this step (1-based), next to the instruction it
   *  illustrates, instead of in the example section. */
  diagramAtStep?: number;
  /** The line under the diagram, when the default one is not right. */
  diagramCaption?: string;
}

export interface SituationPage {
  slug: (typeof SITUATION_SLUGS)[number];
  /** The page's heading (h1). */
  title: string;
  /** The <title>: at most 60 characters, to fit a search result. */
  metaTitle: string;
  /** A short name for lists of guides. */
  label: string;
  description: string;
  /** The answer first: one paragraph. */
  answer: string;
  stepsHeading: string;
  /** The workflow, in order (also the HowTo's steps). */
  steps: SituationStep[];
  example: SituationExample;
  sections: SituationSection[];
  questions: GuideQuestion[];
  sources: CompareSource[];
}

export function situationPath(slug: string): string {
  return `/guides/${slug}`;
}

const LIMITS =
  "GitDiagram reads the source files, works out which use which, and an AI model draws the diagram from that and the README. It is a map of the important parts, at most 34 of them, not a complete dependency graph: it can simplify or leave things out, every linked path is checked against the real repository, and it shows the repository as it was when the diagram was made (Regenerate makes a fresh one).";

const SOURCES = {
  navigatingCode: {
    label: "GitHub Docs: Navigating code on GitHub",
    url: "https://docs.github.com/en/repositories/working-with-files/using-files/navigating-code-on-github",
  },
  copilotExplore: {
    label: "GitHub Docs: Exploring a codebase with Copilot",
    url: "https://docs.github.com/en/copilot/tutorials/explore-a-codebase",
  },
  codeOwners: {
    label: "GitHub Docs: About code owners",
    url: "https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners",
  },
  contributing: {
    label: "GitHub Docs: Setting guidelines for repository contributors",
    url: "https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/setting-guidelines-for-repository-contributors",
  },
  mermaidOnGitHub: {
    label: "GitHub Docs: Creating diagrams (Mermaid in Markdown)",
    url: "https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/creating-diagrams",
  },
  mermaid: { label: "Mermaid documentation", url: "https://mermaid.js.org" },
  repoVisualizer: {
    label: "githubocto/repo-visualizer (archived)",
    url: "https://github.com/githubocto/repo-visualizer",
  },
  c4: { label: "The C4 model", url: "https://c4model.com" },
  pat: {
    label: "GitHub Docs: Managing your personal access tokens",
    url: "https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens",
  },
  appAuthorizations: {
    label: "GitHub Docs: Reviewing and revoking authorization of GitHub Apps",
    url: "https://docs.github.com/en/apps/using-github-apps/reviewing-and-revoking-authorization-of-github-apps",
  },
  gitdiagramSource: {
    label: "GitDiagram source code (MIT)",
    url: "https://github.com/ahmedkhaleel2004/gitdiagram",
  },
  dependencyCruiser: {
    label: "dependency-cruiser",
    url: "https://github.com/sverweij/dependency-cruiser",
  },
  pydeps: { label: "pydeps", url: "https://github.com/thebjorn/pydeps" },
  nxGraph: {
    label: "Nx: Explore your workspace (nx graph)",
    url: "https://nx.dev/docs/features/explore-graph",
  },
  turboRun: {
    label: "Turborepo: turbo run reference (--graph)",
    url: "https://turborepo.dev/docs/reference/run",
  },
  bazelQuery: {
    label: "Bazel: Query quickstart",
    url: "https://bazel.build/query/guide",
  },
  pnpmWorkspaces: {
    label: "pnpm: Workspaces",
    url: "https://pnpm.io/workspaces",
  },
  gitLog: { label: "git log", url: "https://git-scm.com/docs/git-log" },
  gitBlame: { label: "git blame", url: "https://git-scm.com/docs/git-blame" },
  reviewingPrs: {
    label: "GitHub Docs: Reviewing proposed changes in a pull request",
    url: "https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/reviewing-proposed-changes-in-a-pull-request",
  },
  ghPrCheckout: {
    label: "GitHub CLI: gh pr checkout",
    url: "https://cli.github.com/manual/gh_pr_checkout",
  },
  searchPrs: {
    label: "GitHub Docs: Searching issues and pull requests",
    url: "https://docs.github.com/en/search-github/searching-on-github/searching-issues-and-pull-requests",
  },
  gource: { label: "Gource", url: "https://gource.io" },
  dependencyGraph: {
    label: "GitHub Docs: About the dependency graph",
    url: "https://docs.github.com/en/code-security/concepts/supply-chain-security/dependency-graph",
  },
  claudeMemory: {
    label: "Claude Code docs: Memory (CLAUDE.md and /init)",
    url: "https://code.claude.com/docs/en/memory",
  },
  claudeMcp: {
    label: "Claude Code docs: MCP",
    url: "https://code.claude.com/docs/en/mcp",
  },
  agentsMd: { label: "AGENTS.md", url: "https://agents.md" },
  grokBuildRules: {
    label: "Grok Build docs (formerly Cursor): Rules",
    url: "https://docs.grok.com/build/agents-window/rules",
  },
  codeSearch: {
    label: "GitHub Docs: Code search syntax",
    url: "https://docs.github.com/en/search-github/github-code-search/understanding-github-code-search-syntax",
  },
  copilotRepository: {
    label: "GitHub Docs: Using Copilot to explore projects",
    url: "https://docs.github.com/en/get-started/exploring-projects-on-github/using-github-copilot-to-explore-projects",
  },
  backstage: {
    label: "Backstage: Software Catalog",
    url: "https://backstage.io/docs/features/software-catalog/",
  },
  deepwiki: {
    label: "DeepWiki docs (Devin docs)",
    url: "https://docs.devin.ai/work-with-devin/deepwiki",
  },
  codeWiki: {
    label: "Google: introducing Code Wiki",
    url: "https://developers.googleblog.com/en/introducing-code-wiki-accelerating-your-code-understanding/",
  },
  claudeHow: {
    label: "Claude Code docs: How Claude Code works",
    url: "https://code.claude.com/docs/en/how-claude-code-works",
  },
  c4Diagrams: {
    label: "The C4 model: diagrams",
    url: "https://c4model.com/diagrams",
  },
  structurizrOther: {
    label: "Structurizr: manual creation vs reverse-engineering",
    url: "https://docs.structurizr.com/getting-started/other",
  },
  terraformGraph: {
    label: "Terraform: terraform graph",
    url: "https://developer.hashicorp.com/terraform/cli/commands/graph",
  },
  serviceGraph: {
    label: "Grafana: Service Graph",
    url: "https://grafana.com/docs/grafana/latest/datasources/tempo/service-graph/",
  },
  kiali: {
    label: "Kiali: topology graph",
    url: "https://kiali.io/docs/features/topology/",
  },
  mcp: {
    label: "Model Context Protocol",
    url: "https://modelcontextprotocol.io",
  },
} satisfies Record<string, CompareSource>;

const FASTAPI_PR = "https://github.com/fastapi/fastapi/pull/16594";

export const SITUATION_PAGES: SituationPage[] = [
  {
    slug: "understand-a-new-codebase",
    label: "Understand a new codebase fast",
    title: "How to understand a new codebase fast",
    metaTitle: "How to Understand a New Codebase Fast",
    description:
      "A first pass through an unfamiliar repository, step by step, and which tool answers which question. For a new job, a first open source contribution, a pull request review or an interview.",
    answer:
      "To understand a new codebase fast, get a map of its main parts before you open any file, then follow one real request or command through the code, run it, and read only what your first task touches. For a GitHub repository the map takes seconds: replace `hub` with `diagram` in its URL (`github.com/posthog/posthog` becomes [gitdiagram.com/posthog/posthog](/posthog/posthog)) for an architecture diagram with every part linked to its code. Your editor, a coding agent and the people on the team then fill in what the map leaves out.",
    stepsHeading: "A first pass, in order",
    steps: [
      {
        name: "Get the map",
        text: "Open the repository's diagram and read the short overview below it. Note the four or five groups, which parts sit on the main path, and the words the project uses for its own parts: they reappear in folder names. Treat the map as a list of places to look, not as the truth about every file.",
      },
      {
        name: "Read the README and the contributing guide",
        text: "They say what the project is for, how to run and test it, and how the team works. Many repositories keep the contributing guide in `CONTRIBUTING.md`; newer ones also have an `AGENTS.md` or `CLAUDE.md` written for coding agents, which often describes the layout. When the setup steps are vague, the CI workflow in `.github/workflows` shows what the project really builds and tests.",
      },
      {
        name: "Follow one path end to end",
        text: 'Pick something a user does (an API request, a CLI command, a button) and trace it from its entry point through the parts on the map. To find the entry point, search GitHub for words you can see from outside, such as a route, a command flag or an error message: `repo:owner/name "exact phrase"`, narrowed with `path:`. Then go-to-definition and find-references do most of the work, in your editor or in the browser with GitHub\'s code navigation.',
      },
      {
        name: "Read the nearest test, then run it",
        text: "The test closest to your path states what goes in and what should come out. Run the tests, start the app, add a log line on the path you traced, or break something on purpose and see which test fails. Code you have run is much easier to remember than code you have read.",
      },
      {
        name: "Ask with context",
        text: 'For code that looks odd, `git log -p -- path/to/file` shows the change that made it so. Ask a coding agent in your checkout narrow questions ("where is a session started?"), and ask the team which parts of the map are wrong, old or about to change. A `CODEOWNERS` file, when there is one, says who owns each folder.',
      },
      {
        name: "Write down what you learned",
        text: "Correct the map as you go: export its Mermaid code, fix the boxes that were wrong and keep it with your notes. It becomes the onboarding document the next person needs.",
      },
    ],
    example: {
      repo: "posthog/posthog",
      diagramAtStep: 1,
      heading: "Example: PostHog's codebase on day one",
      paragraphs: [
        "[PostHog's diagram](/posthog/posthog) (made 2026-10-14) has 20 parts in 5 groups: Collection, Data and queries, Product capabilities, User and agent access, and Platform services, with 16 labeled connections. Two things a newcomer learns from it in a minute: event ingestion is TypeScript under `nodejs/src/ingestion/` (analytics and session replay both build on one shared ingestion framework), while queries run in Python, with `posthog/hogql_queries/query_runner.py` handing results to a query cache that stores large results in object storage.",
        "The overview is also honest about its gaps: its connections come only from the README and the sampled files, so it does not claim an end-to-end pipeline it has not seen. That tells you where to start reading: the query runner, the ingestion framework, and whatever connects them.",
      ],
    },
    sections: [
      {
        id: "which-tool",
        heading: "Which tool answers which question",
        paragraphs: [
          "Most of the work needs only GitHub and your editor. Add a tool when you have the question it answers.",
          LIMITS,
        ],
        table: {
          columns: ["Your question", "Where to look"],
          rows: [
            [
              "What are the main parts, and how do they connect?",
              "The team's architecture docs, or GitDiagram for a GitHub repository",
            ],
            [
              "What does this part do, in words?",
              "[DeepWiki](/compare/deepwiki) for public repositories, or a coding agent in your checkout ([compared](/guides/ai-tools-that-explain-a-github-repository))",
            ],
            [
              "Where is this implemented, and what calls it?",
              "Your editor or GitHub's code navigation; [Sourcegraph](/compare/sourcegraph) across many repositories",
            ],
            [
              "What exactly imports what?",
              "`nx graph` in an Nx workspace, or [an import-graph tool for your language](/visualize-codebase#by-language)",
            ],
            [
              "Who owns this?",
              "`CODEOWNERS`, or a service catalog such as Backstage if your company runs one",
            ],
            [
              "Why is it like this?",
              "`git log -p`, `git blame` and the linked pull request",
            ],
          ],
        },
      },
      {
        id: "review-a-pull-request",
        heading: "When you have to review a pull request in it",
        paragraphs: [
          "Read the description and the linked issue, then place the changed files on the map: the connections into and out of those parts are what the change can break. Read the tests first, the core change next and its callers last. `gh pr checkout <number>` gets you a copy to run.",
          `For example, [FastAPI pull request #16594](${FASTAPI_PR}) changes 17 files, but only 3 are source files: \`fastapi/routing.py\` and two in \`fastapi/dependencies/\`. On [FastAPI's diagram](/fastapi/fastapi) those are route dispatch and dependency solving, which sit on every request's path, so validation of query, header, cookie and form parameters is what to check.`,
        ],
      },
      {
        id: "before-an-interview",
        heading: "When you are preparing for an interview",
        paragraphs: [
          "If the company has a public repository, learn the product's shape, not its code. Aim to say in three sentences what the main parts are and how a request moves through them. Then skim recently merged pull requests (search `is:pr is:merged`) for what the team is changing now, and bring two or three specific questions. Say you studied the public repository; don't claim to know internals you haven't seen.",
        ],
      },
    ],
    questions: [
      {
        question:
          "It's my first week and the codebase is huge. How do I get a mental model fast?",
        answer:
          "Get a map of the main parts first (for a GitHub repository, replace `hub` with `diagram` in its URL), trace one real request through it, run it locally, and ask the team which parts of the map are wrong. Read deeply only what your first task touches.",
      },
      {
        question:
          "How do I get to know an open source project before my first contribution?",
        answer:
          "Read its contributing guide, look at the architecture diagram to find the part your issue is in, then read recently merged pull requests in that part: they show the review style and where the tests go.",
      },
      {
        question:
          "I have to review a big pull request in a repo I don't know. How do I see how the pieces fit together first?",
        answer:
          "Open an architecture diagram of the repository, mark the parts the changed files belong to, and look at what those parts connect to. Then read the description, the tests and the change in that order.",
      },
    ],
    sources: [
      SOURCES.navigatingCode,
      SOURCES.codeSearch,
      SOURCES.gitLog,
      SOURCES.copilotExplore,
      SOURCES.contributing,
      SOURCES.codeOwners,
      SOURCES.backstage,
      SOURCES.reviewingPrs,
      SOURCES.ghPrCheckout,
      SOURCES.searchPrs,
      { label: "fastapi/fastapi pull request #16594", url: FASTAPI_PR },
    ],
  },
  {
    slug: "understand-a-monorepo",
    label: "Understand a large monorepo",
    title: "How to understand a large monorepo",
    metaTitle: "How to Understand a Large Monorepo",
    description:
      "Find the workspace list, draw the package graph with the monorepo's own tool, get a runtime picture of how the apps talk, then go deep in one package. With real examples.",
    answer:
      "To understand a large monorepo, start from its list of packages, not its files: find which apps run, which shared packages everything depends on, and who owns what, then go deep only in the packages your work touches. The monorepo's build tool draws the exact package graph (`nx graph` in Nx, `turbo run build --graph` in Turborepo, `bazel query` in Bazel). For a picture of what the main parts do and how they talk at runtime, an architecture diagram of the whole repository helps: [gitdiagram.com/supabase/supabase](/supabase/supabase) maps Supabase's monorepo in 18 parts.",
    stepsHeading: "How to approach it",
    steps: [
      {
        name: "Find the workspace definition",
        text: "Look for `pnpm-workspace.yaml`, `workspaces` in the root `package.json`, `nx.json`, `turbo.json`, `go.work`, a `[workspace]` table in `Cargo.toml`, or Bazel `BUILD` files. It lists every package. Most monorepos split them into things that run (`apps/`, `services/`) and shared code (`packages/`, `libs/`).",
      },
      {
        name: "Draw the package graph with the repository's own tool",
        text: "In Nx, `nx graph` opens an interactive graph in the browser and `nx graph --focus <project>` narrows it to one project. In Turborepo, `turbo run build --graph=graph.svg` writes the task graph as SVG, HTML, Mermaid or DOT. In Bazel, `bazel query 'deps(//path:target)'` lists what a target depends on. These graphs are exact because they come from the build configuration.",
      },
      {
        name: "Get the runtime picture",
        text: "A package graph shows who imports whom, not which app calls which service over the network or which job reads which queue. Look for architecture docs in the repository, and open its diagram on GitDiagram for a first picture of the main parts and their connections.",
      },
      {
        name: "Find the owners",
        text: "A `CODEOWNERS` file maps folders to the teams that review them: it tells you whom to ask about each part, and which parts are shared by everyone.",
      },
      {
        name: "Narrow to your slice",
        text: "Pick the app you work on and follow only its dependencies (`nx graph --focus`, or a Turborepo filter such as `--filter=<package>...`). Leave the rest of the repository for later.",
      },
    ],
    example: {
      repo: "supabase/supabase",
      heading: "Example: the Supabase monorepo",
      paragraphs: [
        "Supabase's repository is a pnpm and Turborepo workspace with 8 folders under `apps/` and 16 under `packages/` (checked 2026-11-09). [Its diagram](/supabase/supabase) has 18 parts in 4 groups (Dashboard, Database and APIs, Platform Services, Developer Resources) and 18 connections. The main path: a developer uses Studio (`apps/studio`), whose data layer (`apps/studio/data`) queries Postgres; Postgres is served as REST by PostgREST and as GraphQL by pg_graphql and streams changes to Realtime; an Envoy proxy routes requests to PostgREST, GoTrue auth, the Storage API and Functions.",
        "It also shows the limit of one diagram for a monorepo: Postgres, PostgREST and GoTrue appear without links because they are services the README describes, not folders in this repository, and most of `packages/` is not on the map. For those, the package graph from the steps above is the better tool.",
      ],
    },
    sections: [
      {
        id: "gitdiagram-limits",
        heading: "What a whole-repository diagram can and can't show",
        paragraphs: [
          "GitDiagram diagrams a whole repository with at most 34 parts. In a monorepo with hundreds of packages that makes it a top-level map: which apps and services exist and how they connect. It does not list every package, and a link to a folder inside the repository opens the diagram of the whole repository, not of that folder.",
          LIMITS,
        ],
      },
    ],
    questions: [
      {
        question:
          "I just joined a team with a huge monorepo. What's the fastest way to understand its architecture?",
        answer:
          "Read the workspace definition to see every package, draw the package graph with the repository's build tool (`nx graph`, `turbo run build --graph`, `bazel query`), get a runtime overview from the architecture docs or a generated diagram, and then focus on the one app you work on and its dependencies.",
      },
      {
        question: "Can GitDiagram diagram one package inside a monorepo?",
        answer:
          "Not on its own today: it diagrams the whole repository. For one package, use the monorepo's own graph tool, or ask a coding agent in your checkout to draw that package.",
      },
    ],
    sources: [
      SOURCES.nxGraph,
      SOURCES.turboRun,
      SOURCES.bazelQuery,
      SOURCES.pnpmWorkspaces,
      SOURCES.codeOwners,
    ],
  },
  {
    slug: "readme-architecture-diagram",
    label: "Add an architecture diagram to your README",
    title: "How to add an architecture diagram to your GitHub README",
    metaTitle: "Add an Architecture Diagram to Your GitHub README",
    description:
      "GitHub renders Mermaid in Markdown, so a README diagram can be text that changes with your code. Generate a first draft from your repository, trim it, paste it, keep it current.",
    answer:
      "The easiest way to put an architecture diagram in a GitHub README is a Mermaid code block: GitHub draws any code block marked `mermaid` as a diagram, so the diagram lives in the README as text and changes with the code in pull requests. You don't have to write it from scratch: open your repository on GitDiagram (replace `hub` with `diagram` in its URL), choose Export, then Copy Mermaid, and paste the code into a `mermaid` block. Or choose README picture for a picture of the diagram that opens the interactive version and updates whenever the diagram does.",
    stepsHeading: "Step by step",
    steps: [
      {
        name: "Make the diagram",
        text: "Open `gitdiagram.com/{owner}/{repo}` for your repository. For a private repository, give it read access first ([how](/guides/private-repository-diagram)).",
      },
      {
        name: "Pick the form",
        text: "Export offers four. Copy Mermaid gives editable text that GitHub renders and that shows up in diffs. README picture copies Markdown for an image at `gitdiagram.com/{owner}/{repo}/diagram.png` that links to the interactive diagram and follows the latest diagram. Download PNG gives a fixed image to commit. README badge copies a small badge that opens the diagram.",
      },
      {
        name: "Trim it for readers",
        text: "A README diagram is for someone deciding whether and where to contribute, so keep the groups and the main path and drop the rest. Rename boxes to the words your team uses. The exported code links each box to its file with `click` lines; keep or delete them.",
      },
      {
        name: "Paste it",
        text: "Put the code between a line with three backticks and `mermaid`, and a closing line of three backticks, usually under an Architecture heading. GitHub renders it in the README, issues, pull requests and wikis.",
      },
      {
        name: "Keep it current",
        text: "Edit the Mermaid in the pull request that changes the architecture, or regenerate the diagram after a big change. A README picture updates by itself when the diagram is regenerated.",
      },
    ],
    example: {
      repo: "ahmedkhaleel2004/gitdiagram",
      heading: "Example: GitDiagram's own README diagram",
      paragraphs: [
        "[GitDiagram's diagram of its own repository](/ahmedkhaleel2004/gitdiagram) (as of 2026-12-10) has 24 parts in 5 groups (Diagram page, Diagram generation, Explainer videos, Agent access, Storage & live ops) and 31 connections. For a README you would keep one group, as in the trimmed excerpt below: the exported code, with the other groups and the `click` and styling lines removed.",
      ],
      code: {
        caption:
          "README.md: a trimmed excerpt of the exported Mermaid for ahmedkhaleel2004/gitdiagram",
        text: [
          "## Architecture",
          "",
          "```mermaid",
          "flowchart TD",
          'subgraph group_generation["Diagram generation"]',
          '  node_stream_route["Generation stream API<br/>[route.ts]"]',
          '  node_github_fetch["GitHub fetcher<br/>[github.ts]"]',
          '  node_source_context["Source sampler<br/>[source-context.ts]"]',
          '  node_graph_compiler["Graph compiler<br/>[graph.ts]"]',
          "end",
          'node_stream_route -->|"fetches tree, README"| node_github_fetch',
          'node_stream_route -->|"samples source files"| node_source_context',
          'node_stream_route -->|"compiles Mermaid"| node_graph_compiler',
          "```",
        ].join("\n"),
      },
    },
    sections: [
      {
        id: "other-ways",
        heading: "Which way to make it",
        paragraphs: [
          "Mermaid text is the best default, because a reviewer can see in the pull request when it no longer matches the code. The others fit when you need something it can't do.",
          'Whichever you choose, check it before you commit: does each arrow exist in the code, does its label say what happens ("publishes a job", not "uses"), and can a newcomer read it without scrolling?',
          LIMITS,
        ],
        table: {
          columns: ["Way", "Good for", "Watch out for"],
          rows: [
            [
              "Generate it with GitDiagram, paste the Mermaid",
              "A first draft of the whole repository",
              "Trim it, and correct what the AI got wrong",
            ],
            [
              "Ask a coding agent in your checkout",
              "One flow, such as a login or a job",
              "Tell it to name the file behind each arrow",
            ],
            [
              "Write the [Mermaid](/compare/mermaid) yourself",
              "A small system you know well",
              "Nothing updates it but you",
            ],
            [
              "[dependency-cruiser](/compare/dependency-cruiser) or [Pyreverse](https://pylint.pycqa.org/en/latest/additional_tools/pyreverse/index.html), which can output Mermaid",
              "Exact JavaScript imports, or Python classes and packages",
              "Too big for a README unless you limit it to a few folders",
            ],
            [
              "draw.io or Excalidraw, saved as an image",
              "A hand-designed picture",
              "Changes don't show in a diff",
            ],
          ],
        },
      },
    ],
    questions: [
      {
        question:
          "How can I add a professional-looking architecture diagram to my portfolio project on GitHub?",
        answer:
          "Generate a first draft from the repository, then trim it to a few groups with clear names and labeled arrows on the main path, and paste it as a Mermaid block under an Architecture heading. A reader should understand what the project does from the boxes alone.",
      },
      {
        question: "Does GitHub render Mermaid diagrams in a README?",
        answer:
          "Yes. A code block fenced with `mermaid` in a Markdown file, issue, pull request or wiki is drawn as a diagram.",
      },
    ],
    sources: [
      SOURCES.mermaidOnGitHub,
      SOURCES.mermaid,
      SOURCES.dependencyCruiser,
      {
        label: "Pyreverse docs",
        url: "https://pylint.pycqa.org/en/latest/additional_tools/pyreverse/index.html",
      },
    ],
  },
  {
    slug: "private-repository-diagram",
    label: "Diagram a private repository",
    title: "How to get an architecture diagram of a private GitHub repository",
    metaTitle: "Architecture Diagram of a Private GitHub Repo",
    description:
      "Give read-only access to just the repositories you choose, with GitHub sign-in or a fine-grained token, and get a private interactive diagram. What is sent where, and how to revoke it.",
    answer:
      "To diagram a private GitHub repository, give the tool read-only access to that repository and nothing else. On GitDiagram, choose Private repos in the header, then Continue with GitHub and pick only the repositories it may read, or paste a fine-grained personal access token limited to that repository with Contents set to Read-only. The diagram is stored privately and can be read only with the same access. If the code must not be sent to any outside service, use a tool that runs on your own machine instead.",
    stepsHeading: "Step by step",
    steps: [
      {
        name: "Open GitHub access",
        text: "Choose Private repos in GitDiagram's header. It offers two ways in: signing in with GitHub, or a token.",
      },
      {
        name: "Grant read access to only what you need",
        text: "Continue with GitHub gives GitDiagram read-only access to only the repositories you pick, and you can remove it at any time in your GitHub settings. With a token instead, use Create token on GitHub: it opens GitHub's fine-grained token page with the name, a 30-day expiry and Contents: Read-only already filled in; choose the owner and select the repository. Metadata read access is added by GitHub automatically. An organization may need its admin to approve the token.",
      },
      {
        name: "Make the diagram",
        text: "Open `gitdiagram.com/{owner}/{repo}` as you would for a public repository. To make the diagram, a map of the repository's files and which use which, parts of the README and, in some cases, excerpts of the code are sent to the AI provider that writes it.",
      },
      {
        name: "Know where it is kept",
        text: "Your sign-in or token is kept in a protected browser cookie for up to 30 days and sent with your own requests; it is never saved on GitDiagram's servers. The diagram is stored in a separate private location that only the same access can read. It does not appear in Browse, in the Markdown pages for agents or in the MCP server, which serve public repositories only.",
      },
      {
        name: "Remove access when you're done",
        text: "Disconnect in the same dialog, and revoke the token or the app's authorization in your GitHub settings.",
      },
    ],
    example: {
      repo: "expressjs/express",
      heading: "What you get",
      paragraphs: [
        "A private repository's diagram looks and works like any public one, such as [Express's](/expressjs/express): 12 parts (9 of them in 4 groups) with 18 labeled connections, each part linked to its file on GitHub, a written overview, and Export for PNG or Mermaid. Only the link to it stays private.",
      ],
    },
    sections: [
      {
        id: "keep-code-local",
        heading: "When the code can't leave your machine",
        paragraphs: [
          "Import-graph tools run entirely on your computer: [dependency-cruiser](/compare/dependency-cruiser) or [Madge](/compare/madge) for JavaScript and TypeScript, `pydeps` for Python, and the dependency diagrams in JetBrains IDEs. They show every import rather than an overview, but nothing is uploaded. Coding agents such as Claude Code or Copilot can draw a diagram from your checkout too, though they send code to their own model provider.",
          "GitDiagram is open source under the MIT license, so a team can also run it on its own infrastructure with its own AI provider key, and choose where the code goes.",
          LIMITS,
        ],
      },
    ],
    questions: [
      {
        question: "Does GitDiagram store my GitHub token?",
        answer:
          "No. It is kept in a protected cookie in your browser for up to 30 days and sent only with your own requests; it is never saved on GitDiagram's servers.",
      },
      {
        question: "Can other people see my private repository's diagram?",
        answer:
          "No. It is stored apart from public diagrams and can be read only with the same GitHub access that made it. It is not listed in Browse or served to agents.",
      },
    ],
    sources: [SOURCES.pat, SOURCES.appAuthorizations, SOURCES.gitdiagramSource],
  },
  {
    slug: "legacy-codebase",
    label: "Understand and document a legacy codebase",
    title: "How to understand and document a legacy codebase",
    metaTitle: "How to Understand and Document a Legacy Codebase",
    description:
      "Inherited a codebase with no docs, or a contractor's handoff? Map it, find the entry points and data, read the history, pin behavior with tests, and write the architecture down where it stays current.",
    answer:
      "With a legacy codebase and no documentation, work from the outside in: get a map of the main parts, find where execution starts and what data it keeps, read the history before the code, and write down what you learn as you go. A diagram generated from the repository is a fast first map; for a GitHub repository, replace `hub` with `diagram` in its URL. Before you change anything, get an exact import graph and tests that pin the current behavior, because a generated map simplifies.",
    stepsHeading: "A workflow that holds up",
    steps: [
      {
        name: "Get a first map",
        text: "Open the repository's diagram and its overview. The Markdown version (add `.md` to the page URL) also lists the main entry points and, for each connection, the file it was read from.",
      },
      {
        name: "Find where it starts and what it stores",
        text: "Look for the entry points (a `main`, the server setup, route tables, scheduled jobs) and for the data: the database schema and migrations usually describe the business better than any comment.",
      },
      {
        name: "Read the history",
        text: "`git log --follow <file>` shows how a file got here, and `git blame` shows which commit wrote a line; the commit messages and linked issues often explain the odd parts.",
      },
      {
        name: "Get exact dependencies before you refactor",
        text: "A generated diagram is a map, not a proof. Before moving code, draw the real import graph with dependency-cruiser or Madge (JavaScript), `pydeps` (Python) or your IDE, and add rules in CI that stop new cycles.",
      },
      {
        name: "Pin the behavior with tests",
        text: "Write tests that record what the code does today, right or wrong, around the part you will change. They tell you when a refactor changed behavior.",
      },
      {
        name: "Write the architecture down next to the code",
        text: "Commit a `docs/architecture.md` with a Mermaid diagram (the exported code is a first draft to correct), or a [C4 model](https://c4model.com) for something more formal. To keep a README picture from going stale, use GitDiagram's README picture: it shows the latest diagram after each regeneration.",
      },
    ],
    example: {
      repo: "django/django",
      heading: "Example: a 20-year-old codebase",
      paragraphs: [
        "Django has been developed in public since 2005, which makes it a good stand-in for a large, layered codebase. [Its diagram](/django/django) (made 2026-11-21) has 25 parts in 5 groups (Web Requests, Application Building Blocks, Data Access, Built-in Services, Runtime Support) and 17 connections. It traces the ORM chain from the model manager (`django/db/models/manager.py`) to the QuerySet API (`query.py`) to the SQL query builder (`sql/query.py`), and shows that the admin builds its queries through the QuerySet API (`django/contrib/admin/views/main.py`).",
        "Each of those connections names the file it was read from, so you can check it in a minute. The overview also says which connections it left out because the sampled files did not show them; those are the places to read next.",
      ],
    },
    sections: [
      {
        id: "other-tools",
        heading: "When another tool fits better",
        paragraphs: [
          "For a written explanation of each part, [DeepWiki](/compare/deepwiki) generates a wiki of public repositories. For exact answers across a large codebase, such as every caller of a function, use [Sourcegraph](/compare/sourcegraph) or your IDE. For a maintained, formal model the team owns, [Structurizr](/compare/structurizr) keeps C4 diagrams as code.",
          LIMITS,
        ],
      },
    ],
    questions: [
      {
        question:
          "I inherited a legacy codebase with no documentation. Where do I start?",
        answer:
          "Get a generated map of the main parts, find the entry points and the database schema, read the history with `git log` and `git blame`, and write tests around anything you plan to change before you change it.",
      },
      {
        question:
          "Our architecture docs are always out of date. Can the diagram come from the code?",
        answer:
          "Yes. GitDiagram generates the diagram from the repository, and its README picture always shows the latest diagram; regenerate it after a big change. Keep any hand-written explanation next to it in the repository so it is reviewed with the code.",
      },
    ],
    sources: [
      SOURCES.gitLog,
      SOURCES.gitBlame,
      SOURCES.dependencyCruiser,
      SOURCES.pydeps,
      SOURCES.c4,
    ],
  },
  {
    slug: "system-design-diagram-from-code",
    label: "Make a system design diagram from code",
    title: "How to create a system design diagram from code",
    metaTitle: "How to Create a System Design Diagram From Code",
    description:
      "Find what runs from the deployment files, trace one request to get the arrows, draw it in Mermaid or as a C4 container diagram, then check it. What can be generated and what can't.",
    answer:
      "To make a system design diagram from existing code, list what runs, find what each piece calls, then draw one box per service or data store and one labeled arrow per call. For a GitHub repository you can start from a generated draft: replace `hub` with `diagram` in its URL and GitDiagram draws the main parts and their connections, which you can export as Mermaid and correct. A draft is all a tool can give you from code alone. Which services exist is written in the deployment files, but who calls whom is often decided by configuration at runtime, so check every arrow.",
    stepsHeading: "Step by step",
    steps: [
      {
        name: "List what runs",
        text: "Read the deployment files, not the folder tree: `compose.yaml`, Kubernetes manifests, Helm values, Terraform, a `Procfile`, or the deploy job in CI. Each service, worker, scheduled job, database, queue and outside API becomes one box. `terraform graph` prints the order resources depend on each other, which is not the same as what calls what.",
      },
      {
        name: "Get a draft of the parts",
        text: "Open `gitdiagram.com/{owner}/{repo}` and choose Export, then Copy Mermaid. For code that isn't on GitHub, ask a coding agent in your checkout for a Mermaid flowchart of the services, with the file behind each arrow.",
      },
      {
        name: "Trace one real request",
        text: "Pick one that matters, such as placing an order. Follow it from the route through each HTTP or gRPC client, database call and queue until it ends. Two services in the same Compose file, or a shared library, don't prove that one calls the other.",
      },
      {
        name: "Draw it at one level",
        text: 'Keep services and data stores in one diagram, and leave classes and helpers out. Label each arrow with what crosses it: "publishes order.created", not "uses". In the C4 model this is the container diagram, where a container means an application or a data store, not a Docker container.',
      },
      {
        name: "Check it against the running system",
        text: "If you collect traces, compare the arrows with your service map. If not, ask the person who runs the system. Mark what you couldn't confirm with a dashed line instead of drawing it as fact.",
      },
      {
        name: "Keep it with the code",
        text: "Commit the Mermaid in `docs/architecture.md` or the [README](/guides/readme-architecture-diagram), and change it in the pull request that changes the system.",
      },
    ],
    example: {
      repo: "ollama/ollama",
      heading: "Example: from Ollama's code to one request",
      paragraphs: [
        "[Ollama's diagram](/ollama/ollama), as drawn here, has 23 parts in 4 groups (Inference runtime, Model lifecycle, Service and API, User interfaces) and 27 connections. That is an overview, too much for a design document about one feature. Following one path through it, a request for generated text, leaves the five boxes below.",
        "The dashed arrow comes from the diagram: the connection was inferred, not read from the sampled files, so it is the first one to look up in the code.",
      ],
      code: {
        caption: "One path from Ollama's diagram, cut down by hand",
        text: [
          "flowchart LR",
          '  client["REST client"] -->|"sends requests"| api["REST endpoints<br/>server/routes.go"]',
          '  api -->|"schedules inference"| runner["Runner interface<br/>llm/server.go"]',
          '  runner -->|"runs GGUF"| llama["llama.cpp runner<br/>llm/llama_server.go"]',
          '  runner -.->|"dispatches MLX"| mlx["MLX runner client"]',
        ].join("\n"),
      },
    },
    sections: [
      {
        id: "c4",
        heading: "Can you generate a C4 diagram from code?",
        paragraphs: [
          "Partly. C4 has four levels, and code can tell you less about the higher ones. Structurizr, the tool by the author of C4, says most teams write the model by hand, and that generating it from code takes some work.",
          "GitDiagram's output is not C4. It mixes services and modules in one overview, which makes it a list of candidates for the container and component levels, not a finished C4 model. [Structurizr](/compare/structurizr) is the better tool to keep one in.",
          LIMITS,
        ],
        table: {
          columns: [
            "C4 level",
            "Where it can come from",
            "What a person must add",
          ],
          rows: [
            [
              "System context",
              "A service catalog, or the outside APIs in your configuration",
              "Who uses the system, and why",
            ],
            [
              "Container",
              "Deployment files, or traces from the running system",
              "Which services really call each other",
            ],
            [
              "Component",
              "Static analysis, such as an import graph or Structurizr's finder for Java",
              "Which modules belong together",
            ],
            [
              "Code",
              "Your IDE, Doxygen or Pyreverse",
              "Usually nothing: draw it only when you need it",
            ],
          ],
        },
      },
      {
        id: "microservices",
        heading: "Which microservices talk to which",
        paragraphs: [
          "If you already collect traces, use them: Grafana draws a service graph from Tempo's data, and Kiali draws the traffic in an Istio mesh. Those show the calls that happened. From code alone, trace the HTTP and gRPC clients to their configured addresses, and join publishers to consumers through the name of the queue or topic. When services live in separate repositories, GitDiagram draws each repository on its own, so joining them is up to you.",
        ],
      },
    ],
    questions: [
      {
        question:
          "Can I get an up-to-date architecture diagram from the code instead of drawing it?",
        answer:
          "You can get a draft. GitDiagram draws one from a GitHub repository, and you can regenerate it after a change. For a design document, cut it to the path you are writing about and check each arrow, because it is made by AI from a sample of the files.",
      },
      {
        question: "Does Mermaid create diagrams from code?",
        answer:
          "No. Mermaid draws the text you give it. Something has to read the code and write that text: you, a coding agent, dependency-cruiser for JavaScript imports, or GitDiagram for a GitHub repository.",
      },
    ],
    sources: [
      SOURCES.c4Diagrams,
      SOURCES.structurizrOther,
      SOURCES.terraformGraph,
      SOURCES.serviceGraph,
      SOURCES.kiali,
      SOURCES.mermaidOnGitHub,
    ],
  },
  {
    slug: "ai-tools-that-explain-a-github-repository",
    label: "AI tools that explain a GitHub repository",
    title: "AI tools that explain how a GitHub project works",
    metaTitle: "AI Tools That Explain How a GitHub Project Works",
    description:
      "DeepWiki, Google Code Wiki, GitHub Copilot, Claude Code and GitDiagram compared: what each gives you, what it needs, and which to open first for a repository you don't know.",
    answer:
      "For a public repository you only want to understand, start with the tools that need nothing but its URL. GitDiagram shows the whole project as one clickable diagram with a short explanation: replace `hub` with `diagram` in the URL. DeepWiki writes a wiki you can ask questions: replace `github` with `deepwiki`. Google's Code Wiki does a similar job. For a repository you are working in, ask GitHub Copilot on its GitHub page, or a coding agent such as Claude Code in your checkout, which can read every file and follow one feature through the code. We make GitDiagram, so weigh that accordingly.",
    stepsHeading: "How to use them together",
    steps: [
      {
        name: "See the shape first",
        text: "Open `gitdiagram.com/{owner}/{repo}`. The diagram and the short overview below it tell you what the main parts are called and where they live. Many repositories also have a narrated video of about a minute: add `/video` to the address.",
      },
      {
        name: "Read about the part you care about",
        text: "Open the same repository on `deepwiki.com/{owner}/{repo}` and go to the page for that part, or ask its chat. This goes much deeper than a diagram.",
      },
      {
        name: "Ask narrow questions, and ask for proof",
        text: 'In Copilot, Claude Code or another agent, ask something with a checkable answer: "Where does execution start? Follow one typical request through the code, and name the file and function at each step."',
      },
      {
        name: "Open the files it names",
        text: "All of these can be wrong while sounding sure. An explanation is worth keeping when the files it points to say the same thing. Check its date too: a stored wiki or diagram describes the repository as it was then.",
      },
    ],
    example: {
      repo: "fastapi/fastapi",
      heading: "Example: FastAPI in two of them",
      paragraphs: [
        "[FastAPI on GitDiagram](/fastapi/fastapi), as drawn here, is one picture with 20 parts in 4 groups. You can see in a minute that a request goes from the app through the middleware to route dispatch, which asks dependency solving to work out the inputs before it calls your endpoint.",
        "[FastAPI on DeepWiki](https://deepwiki.com/fastapi/fastapi) is a wiki of 56 pages (counted on 2026-12-25), including whole pages on the dependency injection system and the request processing pipeline. The diagram tells you which of those pages to read.",
      ],
    },
    sections: [
      {
        id: "compared",
        heading: "The tools compared",
        paragraphs: [
          "GitDiagram and DeepWiki open public repositories in a browser with no account. Copilot and coding agents need one, and answer questions about code you have access to.",
          LIMITS,
        ],
        table: {
          columns: ["Tool", "What you get", "Private code", "Weak spot"],
          rows: [
            [
              "GitDiagram",
              "One clickable diagram, a short overview and, for many repositories, a video",
              "Yes, with read-only GitHub access",
              "No chat, and it shows only the main parts",
            ],
            [
              "[DeepWiki](/compare/deepwiki)",
              "A wiki of many pages with diagrams, and a chat",
              "With a Devin account",
              "A lot to read when you only want the outline",
            ],
            [
              "Google Code Wiki",
              "A wiki with diagrams, regenerated as the code changes according to Google, and a Gemini chat",
              "Announced, with a waitlist",
              "A public preview",
            ],
            [
              "GitHub Copilot",
              "Answers on the repository's own GitHub page, based on its files",
              "Yes, for repositories you can open",
              "Needs Copilot access, and you have to know what to ask",
            ],
            [
              "Claude Code, Codex and other coding agents",
              "Answers from the code in your checkout, uncommitted changes included",
              "Yes; the code it reads goes to its model provider",
              "You need to clone the repository, and it uses your plan",
            ],
          ],
        },
      },
      {
        id: "for-agents",
        heading: "When the reader is an AI agent",
        paragraphs: [
          "GitDiagram and DeepWiki both have a free MCP server with no sign-in, for public repositories: `https://gitdiagram.com/mcp` returns the parts, connections and Mermaid of a stored diagram, and `https://mcp.deepwiki.com/mcp` returns wiki pages and answers questions. An agent can also read `gitdiagram.com/{owner}/{repo}.md` directly.",
        ],
      },
    ],
    questions: [
      {
        question:
          "Is there a site that explains a GitHub repository to me like I'm new to it?",
        answer:
          "Yes. GitDiagram shows a public repository as one diagram with a short plain explanation, and often a one-minute video. DeepWiki explains it in many written pages and answers questions. Both need only the repository's URL.",
      },
      {
        question: "Which ones work without cloning the repository?",
        answer:
          "GitDiagram, DeepWiki, Code Wiki and GitHub Copilot on github.com. Coding agents such as Claude Code usually work in a local checkout.",
      },
    ],
    sources: [
      SOURCES.deepwiki,
      SOURCES.codeWiki,
      SOURCES.copilotRepository,
      SOURCES.copilotExplore,
      SOURCES.claudeHow,
      SOURCES.gitdiagramSource,
    ],
  },
  {
    slug: "github-repo-visualizer",
    label: "GitHub repo visualizers",
    title: "GitHub repo visualizer: which kind you need, and how to get it",
    metaTitle: "GitHub Repo Visualizer: Architecture, Files, History",
    description:
      "A GitHub repo visualizer can show the architecture, the folder structure, the commit history or the dependencies. Which tool draws each, in the browser or locally, with a real example.",
    answer:
      "A GitHub repo visualizer can mean four different pictures. For the architecture, the main parts and how they connect, replace `hub` with `diagram` in the repository's URL: GitDiagram shows an interactive diagram in your browser, free, with nothing to install or clone. For the commit history and branches, use `git log --graph` or Gource. For the folder structure, a treemap or circle-packing picture such as GitHub Next's repo-visualizer Action (now archived). For package dependencies, GitHub's dependency graph or an import-graph tool such as dependency-cruiser.",
    stepsHeading: "The four kinds, and what draws each",
    steps: [
      {
        name: "Architecture: the main parts and how they connect",
        text: "Change `github.com/owner/repo` to `gitdiagram.com/owner/repo`, or paste the URL on the [home page](/). The diagram groups the main components, labels the connections and links each part to its code. Good for understanding a project you have never seen.",
      },
      {
        name: "History: commits and branches",
        text: "`git log --graph --oneline --all` draws the branch graph in a terminal, and most Git clients draw it too. Gource turns a repository's history into an animation of who changed what over time.",
      },
      {
        name: "Structure: folders and file sizes",
        text: "GitHub Next's repo-visualizer was a GitHub Action that drew the folder tree as an SVG on every push; it still works as an example but the repository is archived. GitHub's own file browser and `tree` in a terminal are the plain versions.",
      },
      {
        name: "Dependencies: packages and imports",
        text: "GitHub's dependency graph lists the packages a repository depends on, from its manifests and lockfiles. For the imports between your own modules, run [dependency-cruiser](/compare/dependency-cruiser) or [Madge](/compare/madge) for JavaScript, or `pydeps` for Python.",
      },
    ],
    example: {
      repo: "facebook/react",
      heading: "Example: React's repository as an architecture diagram",
      paragraphs: [
        "[React's diagram](/facebook/react) (made 2026-11-14) has 19 parts in 4 groups and 12 connections. The runtime path goes from the application through React's APIs (`packages/react`) to the reconciler, which renders to the DOM; server rendering and React Server Components (Flight) sit beside it. The largest group is the React Compiler, a pipeline from the Babel plugin through HIR construction, inference and validation, and reactive scopes, with a Rust compiler pipeline under `compiler/crates`. That split, a runtime and a compiler in one repository, is the first thing a newcomer needs and the hardest to see from the folder tree.",
      ],
    },
    sections: [
      {
        id: "compare",
        heading: "Comparing the tools",
        paragraphs: [
          "The [codebase visualization tools roundup](/best-codebase-visualization-tools) compares fifteen tools, with each one's price and limits.",
          LIMITS,
        ],
      },
    ],
    questions: [
      {
        question:
          "Is there a site where you change the GitHub URL to see a diagram of the repo?",
        answer:
          "Yes. Replace `hub` with `diagram` in the URL: `github.com/facebook/react` becomes `gitdiagram.com/facebook/react`.",
      },
      {
        question: "Can I visualize a GitHub repository without cloning it?",
        answer:
          "Yes. GitDiagram reads the repository through GitHub and shows the diagram in your browser. History and import-graph tools usually need a local clone.",
      },
    ],
    sources: [
      SOURCES.gitLog,
      SOURCES.gource,
      SOURCES.repoVisualizer,
      SOURCES.dependencyGraph,
      SOURCES.dependencyCruiser,
    ],
  },
  {
    slug: "architecture-map-for-ai-coding-agents",
    label: "Give an AI coding agent a map of your repo",
    title: "How to give an AI coding agent a map of your repository",
    metaTitle: "Give Your AI Coding Agent a Map of Your Repo",
    description:
      "Agents get lost because each session starts knowing nothing about your layout. Give them a short written map in CLAUDE.md or AGENTS.md, generated from the repository, or an MCP server.",
    answer:
      "Coding agents get lost in large repositories because each session starts without knowing how the code is organized. Give them a short written map they load every time: a `CLAUDE.md` for Claude Code, or an `AGENTS.md` for Codex, Grok Build (formerly Cursor) and other agents, naming the main parts, where they live and how they connect. To write it quickly, start from a generated architecture diagram: GitDiagram's Markdown version (`gitdiagram.com/{owner}/{repo}.md`) lists every part with its path and every connection, and its free MCP server lets an agent fetch the diagram itself.",
    stepsHeading: "Step by step",
    steps: [
      {
        name: "Generate the map",
        text: "Open `gitdiagram.com/{owner}/{repo}.md` for a public repository. It has the overview, the main entry points, the Mermaid source, every part with its GitHub link, and every connection.",
      },
      {
        name: "Put the essentials in the agent's instructions",
        text: "Claude Code reads `CLAUDE.md` (its `/init` command writes a first one by exploring the code); Codex and many other agents read `AGENTS.md`; Grok Build, the new name of Cursor, reads `AGENTS.md` and the rules in `.cursor/rules`. Add the main parts with their paths and the main path between them, in a few short lines. A long file costs context in every session.",
      },
      {
        name: "Or let the agent fetch the diagram",
        text: "Connect GitDiagram's MCP server: `claude mcp add --transport http gitdiagram https://gitdiagram.com/mcp` in Claude Code, `codex mcp add gitdiagram --url https://gitdiagram.com/mcp` in Codex, or an entry with that URL in another client's MCP settings. Its tools are `get_repository_diagram`, `find_repository_diagrams` and `get_explainer_video`; no sign-in, public repositories only.",
      },
      {
        name: "Ask the agent for focused views",
        text: "For one request path or one feature, ask the agent in your checkout to draw a Mermaid diagram. It can read every file, which a whole-repository map can't.",
      },
      {
        name: "Keep the map current",
        text: "Update the instructions file in the pull request that changes the architecture, or regenerate the diagram after a big refactor.",
      },
    ],
    example: {
      repo: "openai/codex",
      heading: "Example: what an agent gets for openai/codex",
      diagramCaption:
        "The stored diagram of [openai/codex](/openai/codex) today. It was made again on 2026-12-06, after the call above, and now has 17 parts.",
      paragraphs: [
        "Calling `get_repository_diagram` for [openai/codex](/openai/codex) (on 2026-11-09) returned the stored diagram from 2026-11-06: 16 parts in 4 groups (CLI and sessions, Agent runtime, Tools and extensions, User interfaces) and 15 connections, each part with its path. An excerpt of the Mermaid it returned is below. Several arrows are dashed. In GitDiagram's diagrams a dashed arrow means optional or inferred: strongly implied but not shown in the files that were read. An agent should treat those as hints to check, not facts.",
      ],
      code: {
        caption:
          "An excerpt of the Mermaid returned by get_repository_diagram for openai/codex",
        text: [
          "flowchart TD",
          'subgraph group_entry["CLI and sessions"]',
          '  node_cli["CLI entry<br/>[main.rs]"]',
          '  node_thread["Thread manager<br/>[thread_manager.rs]"]',
          "end",
          'subgraph group_agent["Agent runtime"]',
          '  node_session["Session runtime<br/>[session.rs]"]',
          '  node_model["Model provider<br/>[client_auth.rs]"]',
          '  node_sandbox["Sandbox policy<br/>[manager.rs]"]',
          "end",
          'node_user -->|"starts"| node_cli',
          'node_cli -.->|"starts session"| node_thread',
          'node_thread -.->|"manages"| node_session',
          'node_session -.->|"requests model"| node_model',
          'node_session -.->|"applies policy"| node_sandbox',
          'node_session -.->|"uses tools"| node_mcp_runtime',
        ].join("\n"),
      },
    },
    sections: [
      {
        id: "private-code",
        heading: "Private repositories",
        paragraphs: [
          "The Markdown pages and the MCP server serve public repositories only. For a private one, make the diagram with [GitHub access](/guides/private-repository-diagram), copy its Mermaid and overview into your instructions file, and edit them down to what the agent needs.",
          LIMITS,
        ],
      },
    ],
    questions: [
      {
        question:
          "My AI coding agent keeps getting lost in our codebase. How can I give it a map of the architecture?",
        answer:
          "Put a short map in the file your agent loads every session (`CLAUDE.md` or `AGENTS.md`): the main parts, their paths and how they connect. Generate a first draft from the repository, for example from `gitdiagram.com/{owner}/{repo}.md`, and trim it.",
      },
      {
        question:
          "Is there an MCP server that gives AI assistants an architecture diagram of a GitHub repository?",
        answer:
          "Yes. GitDiagram's read-only server at `https://gitdiagram.com/mcp` (streamable HTTP, no sign-in) returns the stored diagram of a public repository with `get_repository_diagram`.",
      },
    ],
    sources: [
      SOURCES.claudeMemory,
      SOURCES.claudeMcp,
      SOURCES.agentsMd,
      SOURCES.grokBuildRules,
      SOURCES.mcp,
    ],
  },
];

export function situationPage(slug: string): SituationPage | undefined {
  return SITUATION_PAGES.find((page) => page.slug === slug);
}
