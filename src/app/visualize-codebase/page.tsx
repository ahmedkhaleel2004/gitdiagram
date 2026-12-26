import type { Metadata } from "next";
import { Fragment } from "react";
import {
  Editorial,
  EditorialHead,
  EditorialSection,
  editorial,
} from "~/components/e6/editorial";
import { ArticleDiagram } from "~/features/guide/article-diagram";
import { ARTICLE_LAYOUTS } from "~/features/guide/layouts";
import { JsonLd } from "~/components/json-ld";
import { GuideTableView } from "~/features/compare/compare-ui";
import { compareJsonLd } from "~/features/compare/json-ld";
import { articleMetadata } from "~/features/guide/article-metadata";
import { richText } from "~/features/guide/rich-text";
import { UrlSwap } from "~/features/guide/url-swap";
import {
  GUIDE_DESCRIPTION,
  GUIDE_EXAMPLE,
  GUIDE_INTRODUCTION,
  GUIDE_PATH,
  GUIDE_QUESTIONS,
  GUIDE_TITLE,
  GUIDE_TOOLS,
  GUIDE_UPDATED,
  guideSections,
} from "~/features/guide/content";
import { VIDEOS_ENABLED } from "~/lib/video-flag";

export const metadata: Metadata = articleMetadata({
  path: GUIDE_PATH,
  title: "How to Visualize a Codebase: GitHub Architecture Diagrams",
  headline: GUIDE_TITLE,
  description: GUIDE_DESCRIPTION,
});

export default function VisualizeCodebasePage() {
  const sections = guideSections({ videos: VIDEOS_ENABLED });
  return (
    <Editorial>
      <JsonLd
        data={compareJsonLd({
          path: GUIDE_PATH,
          headline: GUIDE_TITLE,
          description: GUIDE_DESCRIPTION,
          sections: sections.map((section) => section.heading),
          questions: GUIDE_QUESTIONS,
          breadcrumbs: [
            { name: "How to visualize a codebase", path: GUIDE_PATH },
          ],
          date: GUIDE_UPDATED,
          published: null,
        })}
      />
      <article>
        <EditorialHead
          kicker="Guide"
          title={GUIDE_TITLE}
          meta={
            <>
              Updated{" "}
              <time dateTime={GUIDE_UPDATED}>
                {new Date(GUIDE_UPDATED).toLocaleDateString("en-US", {
                  year: "numeric",
                  month: "long",
                  day: "numeric",
                  timeZone: "UTC",
                })}
              </time>
            </>
          }
          lede={richText(GUIDE_INTRODUCTION)}
        />
        <UrlSwap {...GUIDE_EXAMPLE} />
        <ArticleDiagram
          layout={ARTICLE_LAYOUTS[GUIDE_EXAMPLE.repo]!}
          repo={GUIDE_EXAMPLE.repo}
          caption={richText(
            "[FastAPI's](/fastapi/fastapi) stored diagram: its main parts in groups, with labeled connections.",
          )}
        />
        <p className={editorial.lead}>{richText(GUIDE_TOOLS)}</p>
        {sections.map((section) => (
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
            {section.entries && (
              <dl className={editorial.entries}>
                {section.entries.map((entry) => (
                  <div key={entry.name}>
                    <dt>{entry.name}</dt>
                    <dd>{richText(entry.text)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </EditorialSection>
        ))}
        <EditorialSection id="questions" heading="Questions">
          {GUIDE_QUESTIONS.map(({ question, answer }) => (
            <div key={question} className={editorial.qa}>
              <h3>{question}</h3>
              <p>{richText(answer)}</p>
            </div>
          ))}
        </EditorialSection>
      </article>
    </Editorial>
  );
}
