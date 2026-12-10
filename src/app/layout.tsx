import "~/styles/globals.css";

import { type Metadata } from "next";
import { Archivo, Martian_Mono } from "next/font/google";
import { Header } from "~/components/header";
import { Footer } from "~/components/footer";
import { LivePresence } from "~/components/live-presence";
import { CSPostHogProvider } from "./providers";
import { SponsorCampaignProvider } from "~/hooks/use-sponsor-campaign";
import { renderedSponsorSchedule } from "~/lib/sponsor-campaign";
import { SITE_URL } from "~/lib/site";
import { chunkReloadScript } from "~/lib/chunk-reload";

// E6's type: Archivo for words (its width axis sets the display cut) and
// Martian Mono for paths, labels and the field. Self-hosted by next/font.
const archivo = Archivo({
  subsets: ["latin"],
  axes: ["wdth"],
  variable: "--font-archivo",
  display: "swap",
});
const martianMono = Martian_Mono({
  subsets: ["latin"],
  axes: ["wdth"],
  variable: "--font-martian",
  display: "swap",
});

export const metadata: Metadata = {
  title: "GitDiagram",
  description:
    "Turn any GitHub repository into an interactive diagram for visualization in seconds.",
  metadataBase: new URL(SITE_URL),
  keywords: [
    "github",
    "git diagram",
    "git diagram generator",
    "git diagram tool",
    "git diagram maker",
    "git diagram creator",
    "diagram",
    "repository",
    "visualization",
    "code structure",
    "system design",
    "software architecture",
    "software design",
    "software engineering",
    "software development",
    "open source",
    "open source software",
    "ahmedkhaleel2004",
    "ahmed khaleel",
    "gitdiagram",
    "gitdiagram.com",
  ],
  authors: [
    { name: "Ahmed Khaleel", url: "https://github.com/ahmedkhaleel2004" },
  ],
  creator: "Ahmed Khaleel",
  openGraph: {
    type: "website",
    locale: "en_US",
    url: SITE_URL,
    title: "GitDiagram - Repository to Diagram in Seconds",
    description:
      "Turn any GitHub repository into an interactive diagram for visualization.",
    siteName: "GitDiagram",
  },
  twitter: {
    card: "summary_large_image",
    title: "GitDiagram - Repository to Diagram in Seconds",
    description:
      "Turn any GitHub repository into an interactive diagram for visualization.",
    creator: "@ahmedkhaleel2004",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-video-preview": -1,
      "max-snippet": -1,
    },
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${archivo.variable} ${martianMono.variable}`}
    >
      <head>
        {/* Before any chunk loads: reload once if one fails (see chunk-reload.ts). */}
        <script dangerouslySetInnerHTML={{ __html: chunkReloadScript }} />
      </head>
      <body className="flex min-h-screen flex-col">
        <CSPostHogProvider>
          <SponsorCampaignProvider {...renderedSponsorSchedule()}>
            <Header />
            <div className="flex-grow">{children}</div>
            <Footer />
          </SponsorCampaignProvider>
          <LivePresence />
        </CSPostHogProvider>
      </body>
    </html>
  );
}
