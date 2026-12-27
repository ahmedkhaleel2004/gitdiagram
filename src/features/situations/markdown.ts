import { codeBlock } from "~/features/diagram/markdown";
import {
  guideMarkdownText as markdownText,
  guideTableMarkdown,
} from "~/features/guide/content";
import { SITE_URL } from "~/lib/site";
import {
  SITUATIONS_CHECKED,
  situationPath,
  type SituationPage,
} from "./content";

// A situation guide as Markdown: /guides/{slug}.md (the proxy rewrites it to
// ./llms.txt like a repository's twin) and the end of /llms-full.txt.

export function situationMarkdown(page: SituationPage, level = 1): string {
  const h = (n: number) => "#".repeat(level + n - 1);
  const { example } = page;
  const lines = [
    `${h(1)} ${page.title}`,
    "",
    `Source: ${SITE_URL}${situationPath(page.slug)}. Written by GitDiagram; checked ${SITUATIONS_CHECKED}.`,
    "",
    markdownText(page.answer),
    "",
    `${h(2)} ${page.stepsHeading}`,
    "",
    ...page.steps.map(
      (step, index) =>
        `${index + 1}. **${step.name}.** ${markdownText(step.text)}`,
    ),
    "",
    `${h(2)} ${example.heading}`,
    "",
    `![Architecture diagram of ${example.repo}](${SITE_URL}/${example.repo}/diagram.png)`,
    "",
    `Interactive diagram: ${SITE_URL}/${example.repo}`,
    "",
  ];
  for (const paragraph of example.paragraphs)
    lines.push(markdownText(paragraph), "");
  if (example.code) lines.push(...codeBlock(example.code));
  for (const section of page.sections) {
    lines.push(`${h(2)} ${section.heading}`, "");
    for (const [index, paragraph] of section.paragraphs.entries()) {
      lines.push(markdownText(paragraph), "");
      if (index === 0 && section.table)
        lines.push(...guideTableMarkdown(section.table));
    }
  }
  if (page.questions.length) {
    lines.push(`${h(2)} Questions`, "");
    for (const { question, answer } of page.questions)
      lines.push(`${h(3)} ${question}`, "", markdownText(answer), "");
  }
  lines.push(`${h(2)} Sources (checked ${SITUATIONS_CHECKED})`, "");
  for (const source of page.sources)
    lines.push(`- [${source.label}](${source.url})`);
  return lines.join("\n").trimEnd();
}
