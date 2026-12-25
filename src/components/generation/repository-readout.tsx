import { ChevronDown } from "lucide-react";
import type { RelatedDiagrams } from "~/features/browse/related";
import {
  entryPointNames,
  type DiagramReadout,
} from "~/features/diagram/readout";
import type { Walkthrough } from "~/features/diagram/walkthrough";
import type { RepositoryName } from "~/lib/repository-name";
import { ProseBlocks, type ProseClasses } from "./architecture-prose";
import { ExpandableProse } from "./expandable-prose";
import { explanationOutline, openingEnd } from "./explanation-outline";
import { ReadmeBadgeLink } from "./readme-badge-link";
import { CONNECTIONS_ID } from "./readout-ids";
import { WalkthroughProse } from "./walkthrough-prose";
import theme from "./workspace.module.css";
import styles from "./readout.module.css";

const PROSE: ProseClasses = {
  heading: styles.heading,
  subheading: styles.subheading,
  list: styles.list,
  rows: styles.rows,
  rowName: styles.rowName,
  rowPath: styles.rowPath,
  rowText: styles.rowText,
  ends: styles.ends,
  more: styles.more,
};

function formatDate(value: string | null): string | null {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time)
    ? new Date(time).toLocaleDateString("en-US", {
        year: "numeric",
        month: "long",
        day: "numeric",
        timeZone: "UTC",
      })
    : null;
}

/**
 * The stored diagram as readable text under the picture: the explanation,
 * then the components and connections behind collapsed disclosures. Rendered
 * on the server, so it is in the page's HTML for search engines and agents.
 * Hidden while the stored diagram is still being drawn and after a new run on
 * the page (readout.module.css), so the first screen is unchanged.
 */
export function RepositoryReadout({
  owner,
  repo,
  name,
  readout,
  markdownPath,
  related,
  hubPath,
  walkthrough,
}: {
  owner: string;
  repo: string;
  /** The repository as GitHub spells it, for the heading. */
  name?: RepositoryName;
  readout: DiagramReadout;
  markdownPath: string;
  /** Other public diagrams in the same language (none: line left out). */
  related?: RelatedDiagrams | null;
  /** The language's architecture-examples page, when it has one. */
  hubPath?: string;
  /**
   * The longer explanation, for the well-known repositories that have one. It
   * stands in for the overview, its notes and the entry points.
   */
  walkthrough?: Walkthrough | null;
}) {
  const shown = name ?? { owner, repo };
  const date = formatDate(readout.lastSuccessfulAt);
  const entryNames = entryPointNames(
    readout.entryPoints.map((entry) => entry.path),
  );
  // The components and connections have their own lists below: the overview
  // leaves out its copies of them, and its caveats go under Notes.
  const outline = explanationOutline(readout.explanation, {
    structured: readout.componentCount > 0,
    notes: true,
  });
  const collapseFrom = openingEnd(outline.blocks);

  return (
    <section
      className={`${theme.controlsTheme} ${styles.readout}`}
      aria-labelledby="repository-readout-title"
    >
      <h2 id="repository-readout-title" className={styles.title}>
        How {shown.owner}/<wbr />
        {shown.repo} works
      </h2>
      {walkthrough && (
        <WalkthroughProse owner={owner} repo={repo} walkthrough={walkthrough} />
      )}
      {!walkthrough && outline.blocks.length > 0 && (
        <ExpandableProse hasMore={collapseFrom !== null}>
          <ProseBlocks
            blocks={outline.blocks}
            classes={PROSE}
            collapseFrom={collapseFrom}
          />
        </ExpandableProse>
      )}
      {!walkthrough && outline.notes.length > 0 && (
        <details className={styles.notes}>
          <summary>
            Notes on accuracy
            <ChevronDown size={13} aria-hidden="true" />
          </summary>
          <div className={styles.notesBody}>
            <ProseBlocks
              blocks={outline.notes}
              classes={PROSE}
              headingLevel={4}
            />
          </div>
        </details>
      )}
      {!walkthrough && readout.entryPoints.length > 0 && (
        <div className={styles.entryPoints}>
          <h3 className={styles.label}>Main entry points</h3>
          <ul>
            {readout.entryPoints.map((entry, index) => (
              <li key={entry.path}>
                <a
                  className={styles.entry}
                  href={entry.href}
                  title={entry.path}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <code>{entryNames[index]}</code>{" "}
                  <span className={styles.entryLabel}>{entry.label}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      {readout.groups.length > 0 && (
        <details className={styles.details}>
          <summary>
            Components{" "}
            <span className={styles.count}>{readout.componentCount}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <div className={styles.detailBody}>
            {readout.groups.map((group) => (
              <div key={group.id ?? "ungrouped"} className={styles.group}>
                <h3>{group.label}</h3>
                {group.description && <p>{group.description}</p>}
                <ul className={styles.rows}>
                  {group.components.map((component) => (
                    <li key={component.id}>
                      <span className={styles.rowName}>
                        {component.href ? (
                          <a
                            href={component.href}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {component.label}
                          </a>
                        ) : (
                          component.label
                        )}
                      </span>
                      <span
                        className={styles.rowPath}
                        data-external={!component.path}
                      >
                        {component.path ?? "External"}
                      </span>
                      {component.description && (
                        <span className={styles.rowText}>
                          {component.description}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </details>
      )}
      {readout.connections.length > 0 && (
        <details id={CONNECTIONS_ID} className={styles.details}>
          <summary>
            Connections{" "}
            <span className={styles.count}>{readout.connections.length}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <div className={styles.detailBody}>
            <ul className={styles.rows}>
              {readout.connections.map((connection, index) => (
                <li key={index}>
                  <span className={styles.ends}>
                    <span className={styles.rowName}>{connection.from}</span>
                    <span aria-label="to"> → </span>
                    <span className={styles.rowName}>{connection.to}</span>
                  </span>
                  {(connection.label || connection.description) && (
                    <span className={styles.rowText}>
                      {connection.label && (
                        <span className={styles.edgeLabel}>
                          {connection.label}
                        </span>
                      )}
                      {connection.label && connection.description && " "}
                      {connection.description}
                    </span>
                  )}
                  {connection.evidencePath && (
                    <span className={styles.rowPath}>
                      {connection.evidencePath}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </details>
      )}
      {related && (
        <nav className={styles.related} aria-labelledby="related-diagrams">
          <h3 id="related-diagrams" className={styles.label}>
            {hubPath ? (
              <a href={hubPath}>More {related.language} diagrams</a>
            ) : (
              <>More {related.language} diagrams</>
            )}
          </h3>
          <ul>
            {related.repositories.map((name) => (
              <li key={name}>
                <a href={`/${name}`}>{name}</a>
              </li>
            ))}
          </ul>
        </nav>
      )}
      <p className={styles.meta}>
        Drawn by GitDiagram
        {date && (
          <>
            {" "}
            on{" "}
            <time dateTime={readout.lastSuccessfulAt ?? undefined}>{date}</time>
          </>
        )}{" "}
        from the repository&apos;s file tree, README and source files.{" "}
        {walkthrough && (
          <>
            The explanation was written by AI from commit{" "}
            <a
              href={`https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tree/${walkthrough.commit}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {walkthrough.commit.slice(0, 7)}
            </a>{" "}
            and checked against its code.{" "}
          </>
        )}
        <a href={markdownPath} type="text/markdown">
          Read as Markdown
        </a>{" "}
        · <ReadmeBadgeLink owner={owner} repo={repo} />
      </p>
    </section>
  );
}
