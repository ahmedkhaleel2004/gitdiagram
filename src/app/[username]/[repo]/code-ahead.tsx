"use client";

import type { ReactNode } from "react";

/**
 * Has the browser fetch its children's code without ever rendering them:
 * React asks for a client component's files as soon as the page's answer
 * names it, and runs them only when it is drawn.
 */
export function CodeAhead(_: { children: ReactNode }) {
  return null;
}
