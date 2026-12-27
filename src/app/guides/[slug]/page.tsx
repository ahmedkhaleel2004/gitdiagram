import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Fragment } from "react";
import { CopyCode } from "~/components/e6/copy-code";
import {
  Editorial,
  EditorialHead,
  EditorialSection,
  RelatedLinks,
  editorial,
} from "~/components/e6/editorial";
import { JsonLd } from "~/components/json-ld";
import {
  GuideTableView,
  Questions,
  Sources,
  checkedDate,
} from "~/features/compare/compare-ui";
import { ROUNDUP_PATH } from "~/features/compare/content";
import { compareJsonLd } from "~/features/compare/json-ld";
import { ArticleDiagram } from "~/features/guide/article-diagram";
import { articleMetadata } from "~/features/guide/article-metadata";
import { articleLayout } from "~/features/guide/layouts";
import { GUIDE_PATH, guidePlainText } from "~/features/guide/content";
import { richText } from "~/features/guide/rich-text";
import {
  SITUATIONS_CHECKED,
  SITUATION_PAGES,
  situationPage,
  situationPath,
  type SituationPage,
} from "~/features/situations/content";
import { SITE_URL } from "~/lib/site";

// Guides built around a situation ("I just joined a team with a huge
// monorepo"). Standalone pages, reached from search, the sitemap,
// /visualize-codebase, the comparison pages and /llms.txt; nothing in the
// site's header, footer or repository pages links here.

export const dynamicParams = false;

export function generateStaticParams() {
  return SITUATION_PAGES.map((page) => ({ slug: page.slug }));
}

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = situationPage((await params).slug);
  if (!page) return {};
  return articleMetadata({
    path: situationPath(page.slug),
    title: page.metaTitle,
    headline: page.title,
    description: page.description,
  });
}

function howTo(page: SituationPage) {
  const url = `${SITE_URL}${situationPath(page.slug)}`;
  return {
    "@type": "HowTo",
    "@id": `${url}#steps`,
    name: page.title,
    description: guidePlainText(page.answer),
    step: page.steps.map((step, index) => ({
      "@type": "HowToStep",
      position: index + 1,
      name: step.name,
      text: guidePlainText(step.text),
      url: `${url}#step-${index + 1}`,
    })),
  };
}

export default async function SituationPageView({ params }: Props) {
  const page = situationPage((await params).slug);
  if (!page) notFound();
  const path = situationPath(page.slug);
  const { example } = page;
  const layout = articleLayout(example.repo);
  const diagram = (
    <ArticleDiagram
      layout={layout}
      repo={example.repo}
      caption={richText(
        example.diagramCaption ??
          `[${example.repo}](/${example.repo}) as it was when this guide was written. The live diagram may be newer.`,
      )}
    />
  );
  return (
    <Editorial>
      <JsonLd
        data={compareJsonLd({
          path,
          headline: page.title,
          description: page.description,
          sections: [
            page.stepsHeading,
            example.heading,
            ...page.sections.map((section) => section.heading),
          ],
          questions: page.questions,
          about: ["GitDiagram"],
          breadcrumbs: [
            { name: "How to visualize a codebase", path: GUIDE_PATH },
            { name: page.label, path },
          ],
          date: SITUATIONS_CHECKED,
          extra: [howTo(page)],
        })}
      />
      <article>
        <EditorialHead
          kicker={<Link href={GUIDE_PATH}>Guide</Link>}
          title={page.title}
          meta={
            <>
              Written by GitDiagram. Checked on{" "}
              <time dateTime={SITUATIONS_CHECKED}>
                {checkedDate(SITUATIONS_CHECKED)}
              </time>{" "}
              (<a href="#sources">sources</a>).
            </>
          }
          lede={richText(page.answer)}
        />

        <EditorialSection id="steps" heading={page.stepsHeading}>
          <ol className={editorial.steps}>
            {page.steps.map((step, index) => (
              <li key={step.name} id={`step-${index + 1}`}>
                <strong>{step.name}.</strong> {richText(step.text)}
                {example.diagramAtStep === index + 1 && diagram}
              </li>
            ))}
          </ol>
        </EditorialSection>

        <EditorialSection id="example" heading={example.heading}>
          {!example.diagramAtStep && diagram}
          {example.paragraphs.map((paragraph) => (
            <p key={paragraph}>{richText(paragraph)}</p>
          ))}
          {example.code && <CopyCode {...example.code} />}
        </EditorialSection>

        {page.sections.map((section) => (
          <EditorialSection
            key={section.id}
            id={section.id}
            heading={section.heading}
          >
            {section.paragraphs.map((paragraph, index) => (
              <Fragment key={paragraph}>
                <p>{richText(paragraph)}</p>
                {index === 0 && section.table && (
                  <GuideTableView table={section.table} />
                )}
              </Fragment>
            ))}
          </EditorialSection>
        ))}

        {page.questions.length > 0 && <Questions questions={page.questions} />}

        <Sources sources={page.sources} checked={SITUATIONS_CHECKED} />

        <RelatedLinks
          title="More guides"
          links={[
            ...SITUATION_PAGES.filter((other) => other.slug !== page.slug).map(
              (other) => ({
                href: situationPath(other.slug),
                text: other.label,
              }),
            ),
            { href: GUIDE_PATH, text: "How to visualize a codebase" },
            {
              href: ROUNDUP_PATH,
              text: "Codebase visualization tools compared",
            },
          ]}
        />
      </article>
    </Editorial>
  );
}
