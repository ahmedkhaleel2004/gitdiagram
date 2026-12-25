import {
  REPORT_URL,
  reportMarkdown,
} from "~/features/architecture-report/content";

// The architecture report as Markdown, for agents and anyone who quotes it.
export const dynamic = "force-static";

export function GET() {
  return new Response(reportMarkdown(), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      // The HTML page is the one to index; this is its plain-text twin.
      Link: `<${REPORT_URL}>; rel="canonical"`,
    },
  });
}
