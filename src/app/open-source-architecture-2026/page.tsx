import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  Editorial,
  EditorialHead,
  EditorialSection,
  editorial,
} from "~/components/e6/editorial";
import { JsonLd } from "~/components/json-ld";
import {
  REPORT,
  REPORT_DATASET,
  REPORT_DESCRIPTION,
  REPORT_FINDINGS,
  REPORT_LIMITS,
  REPORT_PATH,
  REPORT_PUBLISHED,
  REPORT_SCRIPTS,
  REPORT_TITLE,
  REPORT_URL,
} from "~/features/architecture-report/content";
import { HUBS_PATH } from "~/features/architecture-hubs/hubs";
import { SITE_URL } from "~/lib/site";

const OG_IMAGE = `${REPORT_PATH}/opengraph-image`;

export const metadata: Metadata = {
  title: "How Top Open-Source Repos Are Built: 2026 Report",
  description: REPORT_DESCRIPTION,
  alternates: {
    canonical: REPORT_PATH,
    types: { "text/markdown": `${REPORT_PATH}.md` },
  },
  openGraph: {
    title: REPORT_TITLE,
    description: REPORT_DESCRIPTION,
    url: REPORT_URL,
    siteName: "GitDiagram",
    type: "article",
    publishedTime: REPORT_PUBLISHED,
    images: [{ url: OG_IMAGE, width: 1200, height: 630, alt: REPORT_TITLE }],
  },
  twitter: {
    card: "summary_large_image",
    title: REPORT_TITLE,
    description: REPORT_DESCRIPTION,
    images: [OG_IMAGE],
  },
};

const linkClass = "e6-link";
const codeClass = editorial.code;
/** The three series of the era chart: deep purple, light purple, ink. */
const SERIES = [0, 1, 2] as const;

const LANGUAGE_COLUMNS = [
  { key: "cli", heading: "CLI" },
  { key: "web", heading: "Web UI" },
  { key: "desktop", heading: "Desktop" },
  { key: "plugins", heading: "Plugins" },
  { key: "storage", heading: "Data store" },
  { key: "workspace", heading: "Workspace" },
  { key: "llm", heading: "LLM" },
] as const;

const SHORT_LABELS: Record<string, string> = {
  llm: "LLM or AI model",
  mcp: "MCP",
  cli: "Command line",
  web: "Web interface",
  desktop: "Desktop app",
  plugins: "Plugins or extensions",
};

/** A path on gitdiagram.com for a report URL, so it navigates in the app. */
function sitePath(url: string) {
  return url.replace(SITE_URL, "");
}

function RepoLink({ repository, url }: { repository: string; url: string }) {
  return (
    <Link href={sitePath(url)} className={linkClass}>
      {repository}
    </Link>
  );
}

function Examples({
  list,
}: {
  list: ReadonlyArray<{ repository: string; url: string }>;
}) {
  return (
    <>
      {list.map((item, index) => (
        <span key={item.url}>
          {index > 0 && (index === list.length - 1 ? " and " : ", ")}
          <RepoLink {...item} />
        </span>
      ))}
    </>
  );
}

function Bar({
  label,
  value,
  max = 100,
  suffix = "%",
  series = SERIES[0],
}: {
  label: ReactNode;
  value: number;
  max?: number;
  suffix?: string;
  series?: (typeof SERIES)[number];
}) {
  return (
    <div className={editorial.bar}>
      <span className={editorial.barLabel}>{label}</span>
      <span className={editorial.barTrack}>
        <span
          className={editorial.barFill}
          data-series={series}
          style={{ width: `${Math.max(0.5, (value / max) * 100)}%` }}
        />
      </span>
      <span className={editorial.barValue}>
        {value.toLocaleString("en-US")}
        {suffix}
      </span>
    </div>
  );
}

function Swatch({ series }: { series: (typeof SERIES)[number] }) {
  return (
    <span
      className={`${editorial.barFill} ${editorial.swatch}`}
      data-series={series}
    />
  );
}

function Chart({
  id,
  title,
  note,
  children,
}: {
  id: string;
  title: string;
  note: ReactNode;
  children: ReactNode;
}) {
  return (
    <figure
      aria-labelledby={`${id}-caption`}
      className={`${editorial.chart} ${editorial.breakout}`}
    >
      <figcaption id={`${id}-caption`} className={editorial.chartTitle}>
        {title}
      </figcaption>
      <div className={editorial.bars}>{children}</div>
      <p className={editorial.chartNote}>{note}</p>
    </figure>
  );
}

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <EditorialSection id={id} heading={title}>
      {children}
    </EditorialSection>
  );
}

function reportJsonLd() {
  const publisher = {
    "@type": "Organization",
    name: "GitDiagram",
    url: SITE_URL,
  };
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Article",
        "@id": `${REPORT_URL}#article`,
        headline: REPORT_TITLE,
        description: REPORT_DESCRIPTION,
        url: REPORT_URL,
        mainEntityOfPage: REPORT_URL,
        image: `${SITE_URL}${OG_IMAGE}`,
        inLanguage: "en",
        datePublished: REPORT_PUBLISHED,
        dateModified: REPORT_PUBLISHED,
        author: publisher,
        publisher,
        isBasedOn: { "@id": `${REPORT_URL}#dataset` },
      },
      {
        "@type": "Dataset",
        "@id": `${REPORT_URL}#dataset`,
        name: "Architecture of the most-starred open-source repositories (2026)",
        description: `One row per repository: stars, primary language, creation year, component and connection counts, and the architectural traits found in its GitDiagram diagram, for the ${REPORT.sample.size} most-starred public GitHub repositories with a stored diagram.`,
        url: REPORT_URL,
        license: "https://creativecommons.org/licenses/by/4.0/",
        creator: publisher,
        datePublished: REPORT_PUBLISHED,
        temporalCoverage: `${REPORT.sample.diagramDates.first}/${REPORT.sample.diagramDates.last}`,
        isAccessibleForFree: true,
        distribution: [
          {
            "@type": "DataDownload",
            encodingFormat: "text/csv",
            contentUrl: `${SITE_URL}${REPORT_DATASET.csv}`,
          },
          {
            "@type": "DataDownload",
            encodingFormat: "application/json",
            contentUrl: `${SITE_URL}${REPORT_DATASET.json}`,
          },
        ],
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
          {
            "@type": "ListItem",
            position: 2,
            name: "Open-source architecture report 2026",
            item: REPORT_URL,
          },
        ],
      },
    ],
  };
}

export default function ArchitectureReportPage() {
  const r = REPORT;
  const traits = [...r.traits].sort((a, b) => b.share - a.share);
  return (
    <Editorial>
      <JsonLd data={reportJsonLd()} />
      <article>
        <EditorialHead
          kicker="GitDiagram data report"
          title={REPORT_TITLE}
          meta={
            <>
              Published{" "}
              <time dateTime={REPORT_PUBLISHED}>November 9, 2026</time> · from{" "}
              {r.sample.size.toLocaleString("en-US")} stored architecture
              diagrams ·{" "}
              <a href={REPORT_DATASET.csv} download>
                CSV
              </a>{" "}
              ·{" "}
              <a href={REPORT_DATASET.json} download>
                JSON
              </a>
            </>
          }
        />
        <p className={editorial.lede}>
          GitDiagram turns a GitHub repository into an architecture diagram: its
          main components, how they connect, and which file each one lives in.
          It keeps every public diagram it makes,{" "}
          {r.storedPublicDiagrams.toLocaleString("en-US")} of them on{" "}
          {r.indexReadAt}. We read the diagrams of the{" "}
          {r.sample.size.toLocaleString("en-US")} most-starred repositories
          among them, from {r.sample.maxStars.toLocaleString("en-US")} stars
          down to {r.sample.minStars.toLocaleString("en-US")}, and counted what
          they are made of. Every repository named below links to its diagram,
          and a separate page lists the diagrams of{" "}
          <Link href="/most-starred-repositories" className={linkClass}>
            the most-starred GitHub repositories
          </Link>
          .
        </p>

        <Section id="findings" title="Key findings">
          <ul className={editorial.findings}>
            {REPORT_FINDINGS.map((finding) => (
              <li key={finding.title}>
                <strong>{finding.title}.</strong> {finding.text}
              </li>
            ))}
          </ul>
        </Section>

        <Section id="ai" title="AI shows up in the architecture">
          <p>
            Grouped by the year GitHub says each repository was created, the
            newer the project, the more often its diagram has a component for an
            LLM or model provider, speaks the Model Context Protocol, or draws
            an AI agent among the actors that use it. Projects from 2023 and
            2024 lead on LLM components; projects from 2025 on are the first
            where agents are a common kind of user. Examples:{" "}
            <Examples list={r.actors.agentExamples} />.
          </p>
          <Chart
            id="era-chart"
            title="Share of diagrams, by the year the repository was created"
            note={
              <span className={editorial.legend}>
                <span>
                  <Swatch series={SERIES[0]} /> LLM or model component
                </span>
                <span>
                  <Swatch series={SERIES[1]} /> MCP
                </span>
                <span>
                  <Swatch series={SERIES[2]} /> AI agent drawn as a user
                </span>
              </span>
            }
          >
            {r.byEra.map((era) => (
              <div key={era.era} className={editorial.barGroup}>
                <p className={editorial.barGroupTitle}>
                  {era.era} <span>({era.repositories} repositories)</span>
                </p>
                <Bar label="LLM or model" value={era.llm} max={50} />
                <Bar label="MCP" value={era.mcp} max={50} series={SERIES[1]} />
                <Bar
                  label="Agent as a user"
                  value={era.agentActor}
                  max={50}
                  series={SERIES[2]}
                />
              </div>
            ))}
          </Chart>
        </Section>

        <Section id="shape" title="What the top repositories are made of">
          <p>
            Across all {r.sample.size.toLocaleString("en-US")}:{" "}
            {r.storage.share}% draw a data store and {r.queue.share}% a queue or
            event bus; {r.actors.share}% draw at least one outside actor, most
            often a “user” or a “developer”. Repositories with a job or event
            queue include <Examples list={r.queue.examples} />.
          </p>
          <Chart
            id="trait-chart"
            title="Share of all diagrams with each part"
            note="A part counts when a component or group name matches the rule listed under Method; data stores and queues are counted by the shape the diagram draws them with."
          >
            <Bar label="Data store" value={r.storage.share} />
            {traits.map((t) => (
              <Bar
                key={t.key}
                label={SHORT_LABELS[t.key] ?? t.label}
                value={t.share}
              />
            ))}
            <Bar label="Queue or event bus" value={r.queue.share} />
          </Chart>
        </Section>

        <Section id="languages" title="By language">
          <p>
            Each language with at least 40 repositories in the sample. Highest
            share in each column:{" "}
            {LANGUAGE_COLUMNS.map((column, index) => {
              const top = [...r.byLanguage].sort(
                (a, b) => b[column.key] - a[column.key],
              )[0]!;
              return (
                <span key={column.key}>
                  {index > 0 && "; "}
                  {column.heading} {top.language} ({top[column.key]}%)
                </span>
              );
            })}
            .
          </p>
          <div className={`${editorial.tableWrap} ${editorial.breakout}`}>
            <table
              className={`${editorial.table} ${editorial.numeric} ${editorial.dense}`}
            >
              <caption className="sr-only">
                Share of diagrams with each part, by primary language
              </caption>
              <thead>
                <tr>
                  {[
                    "Language",
                    "Repos",
                    ...LANGUAGE_COLUMNS.map((column) => column.heading),
                  ].map((heading) => (
                    <th key={heading} scope="col">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {r.byLanguage.map((l) => (
                  <tr key={l.language}>
                    <th scope="row">{l.language}</th>
                    <td>{l.repositories}</td>
                    {LANGUAGE_COLUMNS.map(({ key }) => (
                      <td key={key}>{l[key]}%</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            Hundreds more diagrams per language, with the same counts:{" "}
            <Link href={HUBS_PATH} className={linkClass}>
              architecture examples by language and kind of project
            </Link>
            .
          </p>
        </Section>

        <Section id="layout" title="How repositories are laid out">
          <p>
            {r.workspace.share}% of diagrams link components to files in
            workspace folders, the sign of a monorepo split into packages.
            packages/ is by far the most common, then apps/ and crates/.
            Examples: <Examples list={r.workspace.examples} />. In Go,{" "}
            {r.conventions.goCmdInternal}% of diagrams link into cmd/ or
            internal/; in Rust, {r.conventions.rustCrates}% link into crates/.
          </p>
          <Chart
            id="workspace-chart"
            title="Repositories linking files in each workspace folder"
            note={`Out of ${r.sample.size.toLocaleString("en-US")}. A repository can use more than one.`}
          >
            {r.workspace.folders.map((folder) => (
              <Bar
                key={folder.name}
                label={<code className={codeClass}>{folder.name}</code>}
                value={folder.repositories}
                max={r.workspace.folders[0]!.repositories}
                suffix=""
              />
            ))}
          </Chart>
          <h3 className={editorial.subhead}>
            The files diagrams point to most, by language
          </h3>
          <p className={editorial.small}>
            The number of repositories whose diagram links a component to a file
            with that name (READMEs left out).
          </p>
          <dl className={`${editorial.fileGrid} ${editorial.breakout}`}>
            {r.entryFilesByLanguage.map((entry) => (
              <div key={entry.language} className="e6-card">
                <dt>{entry.language}</dt>
                <dd>
                  {entry.files.map((file, index) => (
                    <span key={file.name}>
                      {index > 0 && ", "}
                      <code className={codeClass}>{file.name}</code>{" "}
                      {file.repositories}
                    </span>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </Section>

        <Section id="top-ten" title="The ten most-starred repositories">
          <ol className={editorial.ranked}>
            {r.topTen.map((repo, index) => (
              <li key={repo.url}>
                <span aria-hidden="true" className={editorial.rank}>
                  {index + 1}
                </span>
                <div className="min-w-0">
                  <p className={editorial.repoLine}>
                    <Link
                      href={sitePath(repo.url)}
                      className={editorial.repoName}
                    >
                      {repo.repository}
                    </Link>
                    <span className={editorial.repoMeta}>
                      {repo.stars.toLocaleString("en-US")} stars ·{" "}
                      {repo.language ?? "no primary language"} ·{" "}
                      {repo.components} components
                    </span>
                  </p>
                  <p className={editorial.repoDesc}>
                    {repo.groups.join(" · ")}
                  </p>
                </div>
              </li>
            ))}
          </ol>
          <p>
            Six of the ten are lists, books or courses, which GitDiagram
            diagrams as the structure of their content. They stay in the sample
            because they are what the most-starred repositories are.
          </p>
        </Section>

        <Section id="method" title="Method">
          <p>
            We read GitDiagram’s index of stored public diagrams on{" "}
            {r.indexReadAt} and took the{" "}
            {r.candidatesRead.toLocaleString("en-US")} entries with the most
            stars. Of those, {r.excluded.withoutGraph} had a diagram from before
            GitDiagram stored a component graph (made between December 2024 and
            March 2026), {r.excluded.duplicates} were renamed repositories
            stored under two names, {r.excluded.forks} was a fork and{" "}
            {r.excluded.unavailable} no longer exists on GitHub. Stars, primary
            language and creation year come from the GitHub API on{" "}
            {r.indexReadAt}; the sample is the{" "}
            {r.sample.size.toLocaleString("en-US")} most-starred of the rest.
            Only public repositories and public diagrams were read. The median
            diagram has {r.size.components.median} components,{" "}
            {r.size.connections.median} connections and {r.size.groups.median}{" "}
            groups; {r.size.linkedShare}% of components link to a real file or
            folder.
          </p>
          <p>
            A trait counts when this regular expression matches a component or
            group name, lowercased:
          </p>
          <ul className={`${editorial.list} ${editorial.rules}`}>
            {r.traits.map((t) => (
              <li key={t.key}>
                {t.label}: <code className={codeClass}>/{t.rule}/</code>
              </li>
            ))}
            <li>
              AI agent as a user: an outside actor matching{" "}
              <code className={codeClass}>/{r.actors.rule}/</code>
            </li>
          </ul>
          <p>
            The scripts that fetched and counted the data are{" "}
            <a
              href={REPORT_SCRIPTS}
              target="_blank"
              rel="noopener noreferrer"
              className={linkClass}
            >
              in GitDiagram’s repository
            </a>
            . Anyone can check a single row by opening that repository’s
            diagram.
          </p>
        </Section>

        <Section id="limits" title="Limits">
          <ul className={editorial.list}>
            {REPORT_LIMITS.map((limit) => (
              <li key={limit}>{limit}</li>
            ))}
          </ul>
        </Section>

        <Section id="data" title="Download and cite">
          <p>
            One row per repository, with its rank, stars, language, creation
            year, counts and traits:{" "}
            <a href={REPORT_DATASET.csv} download className={linkClass}>
              CSV
            </a>{" "}
            or{" "}
            <a href={REPORT_DATASET.json} download className={linkClass}>
              JSON
            </a>{" "}
            (with the rules). Also as{" "}
            <a href={`${REPORT_PATH}.md`} className={linkClass}>
              Markdown
            </a>
            . Free to reuse under CC BY 4.0. Cite as: GitDiagram, “
            {REPORT_TITLE}”, {REPORT_PUBLISHED}, {REPORT_URL}.
          </p>
          <p>
            To see any repository’s own diagram, replace “hub” with “diagram” in
            its GitHub URL, or{" "}
            <Link href="/visualize-codebase" className={linkClass}>
              read how to visualize a codebase
            </Link>
            .
          </p>
        </Section>
      </article>
    </Editorial>
  );
}
