import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CopyCode } from "~/components/e6/copy-code";
import {
  Editorial,
  EditorialHead,
  EditorialSection,
  editorial,
} from "~/components/e6/editorial";
import { JsonLd } from "~/components/json-ld";
import {
  COMPARE_CHECKED,
  COMPARE_PAGES,
  ROUNDUP_PATH,
  comparePage,
  comparePath,
} from "~/features/compare/content";
import {
  ArticleTable,
  MoreComparisons,
  MoreGuides,
  Questions,
  Sources,
  TryRepository,
  checkedDate,
} from "~/features/compare/compare-ui";
import { compareJsonLd } from "~/features/compare/json-ld";
import { ArticleDiagram } from "~/features/guide/article-diagram";
import { articleMetadata } from "~/features/guide/article-metadata";
import { articleLayout } from "~/features/guide/layouts";
import { richText } from "~/features/guide/rich-text";

// GitDiagram next to one other tool. Standalone pages, reached from search,
// the sitemap, /visualize-codebase and /llms.txt; nothing in the site's
// header, footer or repository pages links here.

export const dynamicParams = false;

export function generateStaticParams() {
  return COMPARE_PAGES.map((page) => ({ tool: page.slug }));
}

type Props = { params: Promise<{ tool: string }> };

function storedLayout(repo: string) {
  const layout = articleLayout(repo);
  if (!layout) throw new Error(`No stored layout for ${repo}.`);
  return layout;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = comparePage((await params).tool);
  if (!page) return {};
  return articleMetadata({
    path: comparePath(page.slug),
    title: page.metaTitle,
    headline: page.title,
    description: page.description,
  });
}

export default async function ComparePageView({ params }: Props) {
  const page = comparePage((await params).tool);
  if (!page) notFound();
  const path = comparePath(page.slug);
  // The two choices, then the same repository in both, then the details.
  const example = page.sections.find(
    (section) => section.id === "same-repository",
  );
  const rest = page.sections.filter((section) => section !== example);
  const renderSection = (section: (typeof page.sections)[number]) => (
    <EditorialSection
      key={section.id}
      id={section.id}
      heading={section.heading}
    >
      {section.paragraphs.map((paragraph) => (
        <p key={paragraph}>{richText(paragraph)}</p>
      ))}
      {section.code && <CopyCode {...section.code} />}
      {section.diagram && (
        <ArticleDiagram
          layout={storedLayout(section.diagram)}
          repo={section.diagram}
          crop
          caption={richText(
            `GitDiagram's stored diagram of [${section.diagram}](/${section.diagram}).`,
          )}
        />
      )}
    </EditorialSection>
  );
  return (
    <Editorial>
      <JsonLd
        data={compareJsonLd({
          path,
          headline: page.title,
          description: page.description,
          sections: [
            "Which to choose",
            ...(example ? [example.heading] : []),
            "At a glance",
            ...rest.map((section) => section.heading),
          ],
          questions: page.questions,
          about: ["GitDiagram", page.tool],
          breadcrumbs: [
            { name: "Codebase visualization tools", path: ROUNDUP_PATH },
            { name: `GitDiagram vs ${page.tool}`, path },
          ],
        })}
      />
      <article>
        <EditorialHead
          kicker={<Link href={ROUNDUP_PATH}>Comparison</Link>}
          title={page.title}
          meta={
            <>
              Written by GitDiagram. Facts about {page.tool} checked against its
              own docs on{" "}
              <time dateTime={COMPARE_CHECKED}>{checkedDate()}</time> (
              <a href="#sources">sources</a>).
            </>
          }
          lede={richText(page.verdict)}
        />

        <EditorialSection id="which-to-choose" heading="Which to choose">
          <div className={editorial.choose}>
            {[
              { tool: page.tool, reasons: page.chooseOther, ours: false },
              {
                tool: "GitDiagram",
                reasons: page.chooseGitDiagram,
                ours: true,
              },
            ].map(({ tool, reasons, ours }) => (
              <div key={tool} className={editorial.chooseSide}>
                <h3 className="e6-kicker">
                  <span
                    className="e6-led"
                    data-on={ours || undefined}
                    aria-hidden="true"
                  />
                  Choose {tool} when
                </h3>
                <ul className={editorial.list}>
                  {reasons.map((reason) => (
                    <li key={reason}>{richText(reason)}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </EditorialSection>

        {example && renderSection(example)}

        <EditorialSection id="at-a-glance" heading="At a glance">
          <ArticleTable wide={false}>
            <thead>
              <tr>
                <th scope="col" className="w-1/5">
                  <span className="sr-only">Question</span>
                </th>
                <th scope="col" className="w-2/5">
                  GitDiagram
                </th>
                <th scope="col" className="w-2/5">
                  {page.tool}
                </th>
              </tr>
            </thead>
            <tbody>
              {page.facts.map((fact) => (
                <tr key={fact.label}>
                  <th scope="row">{fact.label}</th>
                  <td data-label="GitDiagram">{richText(fact.gitdiagram)}</td>
                  <td data-label={page.tool}>{richText(fact.other)}</td>
                </tr>
              ))}
            </tbody>
          </ArticleTable>
        </EditorialSection>

        {rest.map(renderSection)}

        <Questions questions={page.questions} />
        <Sources sources={page.sources} />
        <TryRepository />
        <MoreComparisons current={page.slug} />
        <MoreGuides />
      </article>
    </Editorial>
  );
}
