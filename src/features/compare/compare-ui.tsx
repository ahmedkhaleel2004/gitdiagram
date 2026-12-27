import type { ReactNode } from "react";
import {
  EditorialSection,
  RelatedLinks,
  editorial,
} from "~/components/e6/editorial";
import MainCard from "~/components/main-card";
import { HUBS_PATH } from "~/features/architecture-hubs/hubs";
import type { GuideTable } from "~/features/guide/content";
import { richText } from "~/features/guide/rich-text";
import { SITUATION_PAGES, situationPath } from "~/features/situations/content";
import {
  COMPARE_CHECKED,
  COMPARE_PAGES,
  ROUNDUP_PATH,
  comparePath,
  type CompareSource,
} from "./content";

// Pieces the comparison pages share, in the reading pages' typography
// (components/e6/editorial).

/** A table milled into the slab, its rows turned into blocks on a phone.
 *  `wide` lets it step out past the text column on a wide screen. */
export function ArticleTable({
  children,
  wide = true,
}: {
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className={`${editorial.tableWrap} ${wide ? editorial.breakout : ""}`}>
      <table className={`${editorial.table} ${editorial.stack}`}>
        {children}
      </table>
    </div>
  );
}

/** A guide's table: the first column names each row. */
export function GuideTableView({ table }: { table: GuideTable }) {
  const [first, ...rest] = table.columns;
  return (
    <ArticleTable>
      <thead>
        <tr>
          <th scope="col">{first}</th>
          {rest.map((column) => (
            <th key={column} scope="col">
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map(([name, ...cells]) => (
          <tr key={name}>
            <th scope="row">{richText(name!)}</th>
            {cells.map((cell, index) => (
              <td key={rest[index]} data-label={rest[index]}>
                {richText(cell)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </ArticleTable>
  );
}

export function checkedDate(date: string = COMPARE_CHECKED): string {
  return new Date(date).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** Questions and answers, each a short block. */
export function Questions({
  questions,
}: {
  questions: { question: string; answer: string }[];
}) {
  return (
    <EditorialSection id="questions" heading="Questions">
      {questions.map(({ question, answer }) => (
        <div key={question} className={editorial.qa}>
          <h3>{question}</h3>
          <p>{richText(answer)}</p>
        </div>
      ))}
    </EditorialSection>
  );
}

export function Sources({
  sources,
  checked = COMPARE_CHECKED,
}: {
  sources: CompareSource[];
  /** When the facts were checked. */
  checked?: string;
}) {
  return (
    <EditorialSection id="sources" heading="Sources">
      <p>
        Checked on <time dateTime={checked}>{checkedDate(checked)}</time>.
        Products change: if something here is out of date,{" "}
        {richText(
          "[open an issue](https://github.com/ahmedkhaleel2004/gitdiagram/issues/new).",
        )}
      </p>
      <ul className={editorial.list}>
        {sources.map((source) => (
          <li key={source.url}>
            {richText(`[${source.label}](${source.url})`)}
          </li>
        ))}
      </ul>
    </EditorialSection>
  );
}

/** The repository field, to try GitDiagram right from the article. */
export function TryRepository() {
  return (
    <EditorialSection id="try-it" heading="Try it on a repository">
      <div className={editorial.tryField}>
        <MainCard />
      </div>
    </EditorialSection>
  );
}

/** Links to the other comparisons, the roundup and the guide. */
export function MoreComparisons({ current }: { current?: string }) {
  return (
    <RelatedLinks
      title="More comparisons"
      links={[
        ...COMPARE_PAGES.filter((page) => page.slug !== current).map(
          (page) => ({
            href: comparePath(page.slug),
            text: `GitDiagram vs ${page.tool}`,
          }),
        ),
        ...(current
          ? [
              {
                href: ROUNDUP_PATH,
                text: "All codebase visualization tools compared",
              },
            ]
          : []),
        { href: "/visualize-codebase", text: "How to visualize a codebase" },
        {
          href: HUBS_PATH,
          text: "Open-source architecture examples by language",
        },
      ]}
    />
  );
}

/** Links to the situation guides (/guides/{slug}). */
export function MoreGuides() {
  return (
    <RelatedLinks
      title="Guides by situation"
      links={SITUATION_PAGES.map((page) => ({
        href: situationPath(page.slug),
        text: page.label,
      }))}
    />
  );
}
