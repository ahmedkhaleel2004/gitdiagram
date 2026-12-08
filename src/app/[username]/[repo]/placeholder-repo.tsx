import type { Metadata } from "next";
import Link from "next/link";

import { AddressCard, Mono } from "~/components/address-card";

export const placeholderRepoMetadata: Metadata = {
  title: "Replace user/repo with a repository | GitDiagram",
  description:
    "Swap the example user/repo in the address for any GitHub repository to see its architecture diagram.",
  robots: { index: false, follow: true },
};

/**
 * Shown for a copied example address such as /user/repo: says to swap it
 * for a real repository, with one before and after, then offers the home
 * page's form. It never reads storage, GitHub or a model.
 */
export function PlaceholderRepo({
  username,
  repo,
}: {
  username: string;
  repo: string;
}) {
  const typed = `${username}/${repo}`;
  return (
    <AddressCard
      kicker="An example address"
      // The before and after above is the tip; the form doesn't repeat it.
      hint={false}
      title={
        <>
          Swap <span className="e6-accent">{typed}</span> for a real repository
        </>
      }
    >
      <p>
        <Mono>github.com/fastapi/fastapi</Mono> becomes{" "}
        <Link
          href="/fastapi/fastapi"
          className="e6-link font-mono text-[0.84em] [overflow-wrap:anywhere]"
        >
          gitdiagram.com/fastapi/fastapi
        </Link>
      </p>
    </AddressCard>
  );
}
