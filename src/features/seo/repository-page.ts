import projectTitles from "./project-titles.json";
import { searchTestArm } from "./search-test";
import { titleStart } from "~/lib/repository-name";
import { SITE_URL } from "~/lib/site";
import {
  explanationSummary,
  type DiagramReadout,
} from "~/features/diagram/readout";

// Titles, descriptions and schema.org data for /{owner}/{repo}. Paths are
// lowercase like the page's canonical URL; the names in titles and text are
// spelled as GitHub does when the caller knows it (repositoryName in
// src/lib/repository-name.ts), and a title never opens in lowercase.

const MAX_TITLE_LENGTH = 60;

const repoPath = (owner: string, repo: string) =>
  `/${encodeURIComponent(owner.toLowerCase())}/${encodeURIComponent(repo.toLowerCase())}`;

/** The Markdown twin agents read (rewritten by src/proxy.ts). */
export const repositoryMarkdownPath = (owner: string, repo: string) =>
  `${repoPath(owner, repo)}.md`;

/**
 * A search-title split test. Each repository page lands in arm 0 (today's
 * title) or arm 1 (the variant) by a hash of its lowercase path, salted with
 * the test id so every round reshuffles. Search Console then compares the two
 * halves (experiments/distribution-hillclimb). `null` turns the test off.
 */
export const TITLE_TEST: { id: string; startedOn: string } | null = {
  id: "t1-what-is",
  startedOn: "2026-12-04",
};

export function titleTestArm(owner: string, repo: string, testId: string) {
  return searchTestArm(`${owner}/${repo}`, testId);
}

/**
 * Most searches that reach a repository page are the bare project name
 * ("obamify", "wix3"), from people who want to know what it is. The variant
 * answers that first: "What is obamify? How spu7nix/obamify works (diagram)".
 */
export function whatIsTitle(owner: string, repo: string): string {
  const name = `${owner}/${repo}`;
  const candidates = [
    `What is ${repo}? How ${name} works (diagram)`,
    `What is ${repo}? How it works, in one diagram`,
    `What is ${repo}? How it works (diagram)`,
    `${repo}: how it works (diagram)`,
  ];
  return titleStart(
    candidates.find((title) => title.length <= MAX_TITLE_LENGTH) ??
      `${name}: how it works`,
  );
}

// The second test changes only the selected pages with a public diagram.
// The other half keeps its exact earlier title, as does every nonparticipant.
// No inference or storage read on a page request.
const titles = new Map<string, string | null>();
for (const { control, variant, title } of projectTitles) {
  titles.set(control, null);
  titles.set(variant, title);
}

export function repositoryPageTitle(
  owner: string,
  repo: string,
  hasDiagram = true,
): string {
  const title = titles.get(`${owner}/${repo}`.toLowerCase());
  if (hasDiagram && title) return title;
  // Preserve the old split on both members even if the sitewide test ends.
  const test = title !== undefined ? "t1-what-is" : TITLE_TEST?.id;
  if (test && titleTestArm(owner, repo, test) === 1) {
    return whatIsTitle(owner, repo);
  }
  return architectureTitle(owner, repo);
}

export function architectureTitle(owner: string, repo: string): string {
  const name = `${owner}/${repo}`;
  const candidates = [
    `${repo} architecture diagram: how ${name} is structured`,
    `${repo} architecture diagram: how ${name} works`,
    `${repo} architecture diagram (${name})`,
  ];
  return titleStart(
    candidates.find((title) => title.length <= MAX_TITLE_LENGTH) ??
      `${name} architecture diagram`,
  );
}

/** The explanation's first sentences, or a plain line about the diagram. */
export function repositoryPageDescription(
  owner: string,
  repo: string,
  readout: DiagramReadout | null,
): string {
  return (
    (readout?.explanation && explanationSummary(readout.explanation)) ||
    `Interactive architecture diagram of ${owner}/${repo}: its main components, how they connect, and links to the source on GitHub.`
  );
}

/**
 * The page as a TechArticle about the repository's source code (a plain
 * WebPage until a diagram is stored), plus its breadcrumb trail.
 */
export function repositoryJsonLd(params: {
  owner: string;
  repo: string;
  description: string;
  readout: DiagramReadout | null;
  /** The language's architecture-examples page, a step in the breadcrumb. */
  hub?: { path: string; name: string } | null;
}) {
  const { owner, repo, description, readout, hub } = params;
  const name = `${owner}/${repo}`;
  const url = `${SITE_URL}${repoPath(owner, repo)}`;
  const githubUrl = `https://github.com/${name}`;
  const site = {
    "@type": "WebSite",
    "@id": `${SITE_URL}/#website`,
    name: "GitDiagram",
    url: SITE_URL,
  };
  const publisher = {
    "@type": "Organization",
    name: "GitDiagram",
    url: SITE_URL,
  };
  const page = readout
    ? {
        "@type": "TechArticle",
        "@id": `${url}#article`,
        headline: repositoryPageTitle(owner, repo),
        description,
        url,
        mainEntityOfPage: url,
        inLanguage: "en",
        image: `${url}/opengraph-image`,
        ...(readout.lastSuccessfulAt
          ? { dateModified: readout.lastSuccessfulAt }
          : {}),
        author: publisher,
        publisher,
        about: { "@id": `${url}#repository` },
        isPartOf: site,
        encoding: {
          "@type": "MediaObject",
          encodingFormat: "text/markdown",
          contentUrl: `${SITE_URL}${repositoryMarkdownPath(owner, repo)}`,
        },
      }
    : {
        "@type": "WebPage",
        "@id": `${url}#page`,
        name: titleStart(`${name} architecture diagram`),
        description,
        url,
        inLanguage: "en",
        about: { "@id": `${url}#repository` },
        isPartOf: site,
      };
  return {
    "@context": "https://schema.org",
    "@graph": [
      page,
      {
        "@type": "SoftwareSourceCode",
        "@id": `${url}#repository`,
        name,
        codeRepository: githubUrl,
        url: githubUrl,
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          {
            "@type": "ListItem",
            position: 1,
            name: "GitDiagram",
            item: SITE_URL,
          },
          ...(hub
            ? [
                {
                  "@type": "ListItem",
                  position: 2,
                  name: `${hub.name} architecture examples`,
                  item: `${SITE_URL}${hub.path}`,
                },
              ]
            : []),
          {
            "@type": "ListItem",
            position: hub ? 3 : 2,
            name,
            item: url,
          },
        ],
      },
    ],
  };
}
