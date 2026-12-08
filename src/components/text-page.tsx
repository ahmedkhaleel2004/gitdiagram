import {
  Editorial,
  EditorialHead,
  EditorialSection,
} from "~/components/e6/editorial";

export interface TextPageSection {
  heading: string;
  body: string[];
}

/** A plain page of headed paragraphs: the privacy policy, terms and support. */
export function TextPage({
  title,
  updated,
  sections,
}: {
  title: string;
  updated: string;
  sections: TextPageSection[];
}) {
  return (
    <Editorial>
      <EditorialHead
        kicker="GitDiagram"
        title={title}
        meta={`Last updated ${updated}`}
      />
      {sections.map((section) => (
        <EditorialSection key={section.heading} heading={section.heading}>
          {section.body.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </EditorialSection>
      ))}
    </Editorial>
  );
}
