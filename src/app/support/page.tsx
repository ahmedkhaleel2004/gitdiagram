import type { Metadata } from "next";

import { TextPage, type TextPageSection } from "~/components/text-page";
import { VIDEOS_ENABLED } from "~/lib/video-flag";

export const metadata: Metadata = {
  title: "Support | GitDiagram",
  description:
    "Get help with GitDiagram, its MCP server and the GitDiagram plugin for ChatGPT and Codex.",
  alternates: { canonical: "/support" },
};

const sections: TextPageSection[] = [
  {
    heading: "Contact",
    body: [
      "Email ahmed@gitdiagram.com with the repository and what went wrong; you'll get an answer from the person who builds GitDiagram. Bugs and feature requests are also welcome as [a new issue on GitHub](https://github.com/ahmedkhaleel2004/gitdiagram/issues/new).",
    ],
  },
  {
    heading: "Common questions",
    body: [
      {
        question: "It says I've made too many requests",
        answer:
          "Making new diagrams is free within a shared daily limit, and each person and network has an hourly allowance. Wait a few minutes and try again, or [add your own OpenAI key](dialog:openai-key), billed to your OpenAI account (it is also under OpenAI key in the header, or the ☰ menu on a phone). Diagrams that already exist are free to open.",
      },
      {
        question: "How do I diagram a private repository?",
        answer:
          "Open [Private repos](dialog:private-repos) (also in the header, or the ☰ menu on a phone), then choose Continue with GitHub: it gives GitDiagram read-only access to only the repositories you pick, and you can remove it anytime in your GitHub settings. Or use a personal access token of your own instead. Neither is saved on GitDiagram's servers; [the privacy policy](/privacy) has the details.",
      },
      {
        question: "The diagram is wrong or out of date",
        answer:
          "A diagram is made by an AI model from the repository's README and a map of its source files and which use which, and it shows the repository as it was when it was made. Regenerate, in the ⋯\u00a0menu on the diagram's page, draws it again from the latest code; the featured examples (FastAPI, Flask, Monkeytype and GitDiagram itself) can't be regenerated. If a part is still wrong, email ahmed@gitdiagram.com with the repository and what is off.",
      },
      {
        question: "Can I take my repository's page out of search results?",
        answer:
          "Yes, if the repository is yours. Email ahmed@gitdiagram.com with the repository: its page is kept out of search engines and the sitemap, and still opens for anyone with the link. You can also ask for its diagram to be removed.",
      },
      ...(VIDEOS_ENABLED
        ? [
            {
              question: "Why can't I make a video?",
              answer:
                "Free videos are limited each day, per person, and new ones pause now and then when many are being made. The message says when you can make another, and every video already made stays free to watch. Past the free limit you can pay $3 to have one made; if it can't be made, the payment is refunded automatically.",
            },
          ]
        : []),
      {
        question: "How do I have my data deleted?",
        answer:
          "Email ahmed@gitdiagram.com and say what to delete. [The privacy policy](/privacy) lists what GitDiagram keeps and for how long.",
      },
    ],
  },
  {
    heading: "Using GitDiagram in ChatGPT and Codex",
    body: [
      'Add the GitDiagram plugin, then ask about a public GitHub repository, for example "Show me the architecture of fastapi/fastapi". In ChatGPT the diagram appears in the conversation: drag to move it, pinch or use the buttons to zoom, choose Expand for full screen, and click a component to open its code on GitHub.',
      "The plugin reads diagrams GitDiagram has already made. If a repository has none yet, open the link it gives you: GitDiagram makes the diagram in about 10 seconds, and the plugin can read it after that. The plugin works with public repositories only and needs no account.",
    ],
  },
  {
    heading: "Other AI assistants",
    body: [
      "Any MCP client can connect to gitdiagram.com/mcp (streamable HTTP, no sign-in). Add it with one command:",
      {
        caption: "Claude Code",
        code: "claude mcp add --transport http gitdiagram https://gitdiagram.com/mcp",
      },
      {
        caption: "Codex",
        code: "codex mcp add gitdiagram --url https://gitdiagram.com/mcp",
      },
    ],
  },
];

export default function SupportPage() {
  return (
    <TextPage
      kicker="Help"
      title="Support"
      lede="Answers to what people ask most, and how to reach the person who builds GitDiagram."
      sections={sections}
      contents
    />
  );
}
