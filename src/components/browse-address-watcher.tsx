"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect } from "react";

function Watcher({ onChange }: { onChange: () => void }) {
  const searchParams = useSearchParams();
  useEffect(onChange, [onChange, searchParams]);
  return null;
}

/**
 * Tells a catalog that its address changed. A link to the page a visitor is
 * already on (the header's Browse, the Diagrams and Videos tabs) keeps the
 * catalog mounted and fires no popstate, so nothing else would clear its
 * search. The boundary keeps /videos prerendered (useSearchParams).
 */
export function BrowseAddressWatcher({ onChange }: { onChange: () => void }) {
  return (
    <Suspense fallback={null}>
      <Watcher onChange={onChange} />
    </Suspense>
  );
}
