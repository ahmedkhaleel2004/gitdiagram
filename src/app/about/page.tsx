import type { Metadata } from "next";

import { EditorialClosing, editorial } from "~/components/e6/editorial";
import { TextPage, type TextPageSection } from "~/components/text-page";
import { ArticleDiagram } from "~/features/guide/article-diagram";
import { articleLayout } from "~/features/guide/layouts";
import { richText } from "~/features/guide/rich-text";
import { getCachedBrowseIndexTotal } from "~/server/browse-index-cache";
import { getSponsorStats } from "~/server/sponsor-stats";

export const metadata: Metadata = {
  title: "About | GitDiagram",
  description:
    "What GitDiagram is, who builds it, where it stands and how it is paid for.",
  alternates: { canonical: "/about" },
};

// The figures under the title are live (the same cached reads as /advertise
// and /browse), so the page is rebuilt every few minutes.
export const revalidate = 300;

const OWN_DIAGRAM = "ahmedkhaleel2004/gitdiagram";
const numbers = new Intl.NumberFormat("en-US");

/**
 * Three live figures: visitors in the last 30 days and GitHub stars (from
 * PostHog and GitHub, as on /advertise) and the public diagrams /browse
 * lists. A figure that can't be read is left out, never guessed.
 */
async function liveFacts() {
  const [stats, diagrams] = await Promise.all([
    getSponsorStats(),
    getCachedBrowseIndexTotal().catch((error: unknown) => {
      console.error("About: the browse index total is unavailable.", error);
      return null;
    }),
  ]);
  return [
    stats && {
      value: stats.monthlyVisitors,
      label: "visitors in the last 30 days",
    },
    stats && { value: stats.githubStars, label: "GitHub stars" },
    diagrams ? { value: diagrams, label: "public diagrams" } : null,
  ].filter((fact) => fact !== null);
}

function Facts({ facts }: { facts: { value: number; label: string }[] }) {
  if (!facts.length) return null;
  return (
    <dl className={editorial.facts}>
      {facts.map((fact) => (
        <div key={fact.label}>
          <dt>{fact.label}</dt>
          <dd>
            <span className="e6-led" data-on="true" aria-hidden="true" />
            {numbers.format(fact.value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function sections(): TextPageSection[] {
  const layout = articleLayout(OWN_DIAGRAM);
  return [
    {
      heading: "What GitDiagram does",
      body: [
        "GitDiagram turns any GitHub repository into an interactive architecture diagram. Paste a repository link and it reads the code's structure, then draws the main components and how they connect; click a component to open its code on GitHub. It also makes short narrated explainer videos of a codebase, and offers a public MCP server so coding agents like Claude Code, Codex and ChatGPT can pull the diagram of any repository.",
        "It is for developers getting to know an unfamiliar codebase: engineers joining a project, open-source maintainers explaining theirs, students learning how real software is built, and AI agents that need a map before they change code.",
      ],
      figure: layout && (
        <ArticleDiagram
          layout={layout}
          repo={OWN_DIAGRAM}
          caption={richText(
            `GitDiagram's own code, as GitDiagram draws it ([${OWN_DIAGRAM}](/${OWN_DIAGRAM})).`,
          )}
        />
      ),
    },
    {
      heading: "Where it stands",
      body: [
        "GitDiagram launched in December 2024. More than 800,000 people have used it, including over 100,000 each month. [Its source code is public on GitHub](https://github.com/ahmedkhaleel2004/gitdiagram), where it has more than 20,000 stars.",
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
}

export default async function AboutPage() {
  const facts = await liveFacts();
  return (
    <TextPage
      kicker="Company"
      title="About"
      lede="GitDiagram is made by Ahmed Khaleel, a software engineer in Ancaster, Ontario, Canada, who interned at Microsoft and ElevenLabs. He builds and runs it himself."
      facts={<Facts facts={facts} />}
      sections={sections()}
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
