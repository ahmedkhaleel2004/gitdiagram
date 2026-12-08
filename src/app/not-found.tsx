import type { Metadata } from "next";

import { AddressCard } from "~/components/address-card";

import { NotFoundPath } from "./not-found-path";

export const metadata: Metadata = {
  title: "Page not found | GitDiagram",
};

/**
 * Shown for addresses that match no page, most often `/owner` without a
 * repository (a GitHub profile link with the domain swapped), or a GitHub
 * file link with the domain swapped. It says what missed, offers the
 * diagram that was probably meant, and the real repository field.
 */
export default function NotFound() {
  return (
    <AddressCard kicker="404 · Nothing here" title="This page does not exist">
      <NotFoundPath />
    </AddressCard>
  );
}
