import Link from "next/link";
import {
  Editorial,
  EditorialHead,
  EditorialSection,
  editorial,
} from "~/components/e6/editorial";
import { JsonLd } from "~/components/json-ld";
import {
  COMPARE_CHECKED,
  ROUNDUP_DESCRIPTION,
  ROUNDUP_DISCLOSURE,
  ROUNDUP_META_TITLE,
  ROUNDUP_NOTES,
  ROUNDUP_PATH,
  ROUNDUP_QUESTIONS,
  ROUNDUP_SOURCES,
  ROUNDUP_TITLE,
  ROUNDUP_TOOLS,
  ROUNDUP_VERDICT,
  comparePath,
} from "~/features/compare/content";
import {
  ArticleTable,
  MoreComparisons,
  MoreGuides,
  Questions,
  Sources,
  checkedDate,
} from "~/features/compare/compare-ui";
import { compareJsonLd } from "~/features/compare/json-ld";
import { articleMetadata } from "~/features/guide/article-metadata";
import { richText } from "~/features/guide/rich-text";

// An honest roundup of codebase visualization tools, GitDiagram included.
// Standalone: reached from search, the sitemap, the guide and /llms.txt.

export const metadata = articleMetadata({
  path: ROUNDUP_PATH,
  title: ROUNDUP_META_TITLE,
  headline: ROUNDUP_TITLE,
  description: ROUNDUP_DESCRIPTION,
});

function toolId(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function ToolLink({ href, children }: { href: string; children: string }) {
  return richText(`[${children}](${href})`);
}

export default function BestCodebaseVisualizationToolsPage() {
  return (
    <Editorial>
      <JsonLd
        data={compareJsonLd({
          path: ROUNDUP_PATH,
          headline: ROUNDUP_TITLE,
          description: ROUNDUP_DESCRIPTION,
          sections: [
            "The tools at a glance",
            ...ROUNDUP_TOOLS.map((tool) => tool.name),
            "Also worth knowing",
          ],
          questions: ROUNDUP_QUESTIONS,
          about: ROUNDUP_TOOLS.map((tool) => tool.name),
          breadcrumbs: [
            { name: "Codebase visualization tools", path: ROUNDUP_PATH },
          ],
        })}
      />
      <article>
        <EditorialHead
          kicker="Tools compared"
          title={ROUNDUP_TITLE}
          meta={
            <>
              Written by GitDiagram. Checked against each tool&apos;s own docs
              on <time dateTime={COMPARE_CHECKED}>{checkedDate()}</time>.
            </>
          }
          lede={richText(ROUNDUP_VERDICT)}
        />
        <p className={editorial.small}>{ROUNDUP_DISCLOSURE}</p>

        <EditorialSection id="at-a-glance" heading="The tools at a glance">
          <ArticleTable>
            <thead>
              <tr>
                <th scope="col" className="w-1/4">
                  Tool
                </th>
                <th scope="col" className="w-5/12">
                  Best for
                </th>
                <th scope="col">Reads the code</th>
              </tr>
            </thead>
            <tbody>
              {ROUNDUP_TOOLS.map((tool) => (
                <tr key={tool.name}>
                  <th scope="row">
                    <a href={`#${toolId(tool.name)}`}>{tool.name}</a>
                  </th>
                  <td data-label="Best for">{richText(tool.bestFor)}</td>
                  <td data-label="Reads the code">
                    {richText(tool.readsCode)}
                  </td>
                </tr>
              ))}
            </tbody>
          </ArticleTable>
        </EditorialSection>

        {ROUNDUP_TOOLS.map((tool) => (
          <EditorialSection
            key={tool.name}
            id={toolId(tool.name)}
            heading={tool.name}
          >
            <p>
              <strong>Best for:</strong> {richText(tool.bestFor)}.
            </p>
            <p>{richText(tool.text)}</p>
            <p className={editorial.small}>
              Price: {richText(tool.price)}.{" "}
              {tool.compare ? (
                <Link href={comparePath(tool.compare)} className="e6-link">
                  GitDiagram vs {tool.name}
                </Link>
              ) : tool.href.startsWith("http") ? (
                <ToolLink href={tool.href}>Website</ToolLink>
              ) : null}
            </p>
          </EditorialSection>
        ))}

        <EditorialSection id="also" heading="Also worth knowing">
          {ROUNDUP_NOTES.map((note) => (
            <p key={note}>{richText(note)}</p>
          ))}
        </EditorialSection>

        <Questions questions={ROUNDUP_QUESTIONS} />

        <Sources
          sources={[
            ...ROUNDUP_SOURCES,
            ...ROUNDUP_TOOLS.filter(
              (tool) => tool.href.startsWith("http") && !tool.compare,
            )
              .filter(
                (tool) =>
                  !ROUNDUP_SOURCES.some((source) => source.url === tool.href),
              )
              .map((tool) => ({ label: tool.name, url: tool.href })),
          ]}
        />
        <MoreComparisons />
        <MoreGuides />
      </article>
    </Editorial>
  );
}
