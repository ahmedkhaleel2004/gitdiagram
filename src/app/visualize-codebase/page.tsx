import type { Metadata } from "next";
import {
  Editorial,
  EditorialHead,
  EditorialSection,
  editorial,
} from "~/components/e6/editorial";
import { ArticleDiagram } from "~/features/guide/article-diagram";
import { ARTICLE_LAYOUTS } from "~/features/guide/layouts";
import { JsonLd } from "~/components/json-ld";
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
  guidePlainText,
  guideSections,
} from "~/features/guide/content";
import { SITE_URL } from "~/lib/site";
import { VIDEOS_ENABLED } from "~/lib/video-flag";

export const metadata: Metadata = articleMetadata({
  path: GUIDE_PATH,
  title: "How to Visualize a Codebase: GitHub Architecture Diagrams",
  headline: GUIDE_TITLE,
  description: GUIDE_DESCRIPTION,
});

function guideJsonLd(videos: boolean) {
  const url = `${SITE_URL}${GUIDE_PATH}`;
  const publisher = {
    "@type": "Organization",
    name: "GitDiagram",
    url: SITE_URL,
  };
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "TechArticle",
        "@id": `${url}#article`,
        headline: GUIDE_TITLE,
        description: GUIDE_DESCRIPTION,
        url,
        mainEntityOfPage: url,
        inLanguage: "en",
        dateModified: GUIDE_UPDATED,
        author: publisher,
        publisher,
        articleSection: guideSections({ videos }).map(
          (section) => section.heading,
        ),
      },
      {
        "@type": "FAQPage",
        "@id": `${url}#faq`,
        mainEntity: GUIDE_QUESTIONS.map(({ question, answer }) => ({
          "@type": "Question",
          name: question,
          acceptedAnswer: { "@type": "Answer", text: guidePlainText(answer) },
        })),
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
            name: "How to visualize a codebase",
            item: url,
          },
        ],
      },
    ],
  };
}

export default function VisualizeCodebasePage() {
  const sections = guideSections({ videos: VIDEOS_ENABLED });
  return (
    <Editorial>
      <JsonLd data={guideJsonLd(VIDEOS_ENABLED)} />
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
          quietKey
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
            {section.paragraphs.map((paragraph) => (
              <p key={paragraph}>{richText(paragraph)}</p>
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
