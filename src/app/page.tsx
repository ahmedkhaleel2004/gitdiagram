import type { Metadata } from "next";
import { HomeHero } from "~/components/home-hero";
import styles from "~/components/home-hero.module.css";
import { JsonLd } from "~/components/json-ld";
import { HERO_VARIANT_SCRIPT } from "~/features/home/hero-variants";
import { GITHUB_REPO_URL, SITE_URL } from "~/lib/site";
import { VIDEOS_ENABLED } from "~/lib/video-flag";

// The server-rendered parts (the header's star count, which sponsor campaign
// is scheduled) refresh every five minutes instead of freezing at build time.
export const revalidate = 300;

const HOME_DESCRIPTION = VIDEOS_ENABLED
  ? "Turn any GitHub repository into an interactive architecture diagram or a one-minute explainer video for quick codebase understanding."
  : "Turn any GitHub repository into an interactive architecture diagram for quick codebase understanding.";

export const metadata: Metadata = {
  title: "GitDiagram - Visualize Any GitHub Repository",
  description: HOME_DESCRIPTION,
  alternates: {
    canonical: "/",
  },
};

/** schema.org: the site as a free web application, and how to use it. */
const applicationJsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebApplication",
      "@id": `${SITE_URL}/#app`,
      name: "GitDiagram",
      url: SITE_URL,
      description: `${HOME_DESCRIPTION} Replace "hub" with "diagram" in any GitHub URL (github.com/owner/repo becomes gitdiagram.com/owner/repo) to open the repository's diagram.`,
      applicationCategory: "DeveloperApplication",
      operatingSystem: "Any (web browser)",
      browserRequirements: "Requires JavaScript.",
      isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      featureList: [
        "Interactive architecture diagram of any GitHub repository",
        "Components link to their source files on GitHub",
        "Export as PNG or Mermaid",
        "Private repositories with your own GitHub token",
        ...(VIDEOS_ENABLED ? ["Narrated one-minute explainer videos"] : []),
        "Markdown for AI agents at gitdiagram.com/owner/repo.md",
      ],
      sameAs: [GITHUB_REPO_URL],
      creator: {
        "@type": "Person",
        name: "Ahmed Khaleel",
        url: "https://ahmedkhaleel.com",
      },
    },
    {
      "@type": "WebSite",
      "@id": `${SITE_URL}/#website`,
      name: "GitDiagram",
      url: SITE_URL,
    },
  ],
};

export default function HomePage() {
  return (
    <main className={styles.stage}>
      <JsonLd data={applicationJsonLd} />
      {/* A hero layout on trial (?hero=), styled from the first paint. */}
      <script dangerouslySetInnerHTML={{ __html: HERO_VARIANT_SCRIPT }} />
      <HomeHero videosEnabled={VIDEOS_ENABLED} />
    </main>
  );
}
