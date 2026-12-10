import type { Metadata } from "next";
import { unstable_cache } from "next/cache";
import { getSponsorStats } from "~/server/sponsor-stats";
import { SponsorPageContent } from "./sponsor-page-content";
import { createSponsorContent } from "./sponsor-content";

export const metadata: Metadata = {
  title: "Advertise on GitDiagram",
  description:
    "Reach developers while they are actively inspecting GitHub repositories with GitDiagram.",
  alternates: { canonical: "/advertise" },
};

export const revalidate = 300;

// A route's cached lifetime is the shortest revalidate read while rendering
// it: a page drawn without its figures (the stats read failed) is kept for a
// minute, not five, everywhere it is cached.
const shortenPageLifetime = unstable_cache(
  async () => true,
  ["advertise-stats-failure"],
  { revalidate: 60 },
);

export default async function SponsorPage() {
  const stats = await getSponsorStats();
  if (!stats) await shortenPageLifetime();
  const content = createSponsorContent(stats);
  return <SponsorPageContent content={content} />;
}
