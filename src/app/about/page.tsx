import type { Metadata } from "next";

import { EditorialClosing } from "~/components/e6/editorial";
import { TextPage, type TextPageSection } from "~/components/text-page";

export const metadata: Metadata = {
  title: "About | GitDiagram",
  description:
    "What GitDiagram is, who builds it, where it stands and how it is paid for.",
  alternates: { canonical: "/about" },
};

const sections: TextPageSection[] = [
  {
    heading: "What GitDiagram does",
    body: [
      "GitDiagram turns any GitHub repository into an interactive architecture diagram. Paste a repository link and it reads the code's structure, then draws the main components and how they connect; click a component to open its code on GitHub. It also makes short narrated explainer videos of a codebase, and offers a public MCP server so coding agents like Claude Code, Codex and ChatGPT can pull the diagram of any repository.",
      "It is for developers getting to know an unfamiliar codebase: engineers joining a project, open-source maintainers explaining theirs, students learning how real software is built, and AI agents that need a map before they change code.",
    ],
  },
  {
    heading: "Where it stands",
    body: [
      "GitDiagram launched in December 2024. More than 100,000 people use it each month, and [its source code is public on GitHub](https://github.com/ahmedkhaleel2004/gitdiagram), where it has more than 19,000 stars.",
      "Making a diagram is free. The site is paid for by sponsors, who book [the ad slots on the advertising page](/advertise), and by paid explainer videos.",
    ],
  },
  {
    heading: "Contact",
    body: [
      "Email ahmed@gitdiagram.com. To sponsor GitDiagram, see [Advertise](/advertise); for help with the product, [Support](/support).",
    ],
  },
];

export default function AboutPage() {
  return (
    <TextPage
      kicker="Company"
      title="About"
      lede="GitDiagram is made by Ahmed Khaleel, a software engineer in Ancaster, Ontario, Canada, who interned at Microsoft and ElevenLabs. He builds and runs it himself."
      sections={sections}
      closing={
        <EditorialClosing
          line="See what GitDiagram makes."
          detail="Any public GitHub repository, free."
          href="/"
          label="Diagram a repository"
        />
      }
    />
  );
}
