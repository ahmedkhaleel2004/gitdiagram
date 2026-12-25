import type { CarvedLayout } from "~/features/diagram/carved-layout";
import gitdiagram from "~/features/home/layouts/gitdiagram.json";

import codex from "./layouts/codex.json";
import django from "./layouts/django.json";
import express from "./layouts/express.json";
import fastapi from "./layouts/fastapi.json";
import linux from "./layouts/linux.json";
import n8n from "./layouts/n8n.json";
import ollama from "./layouts/ollama.json";
import posthog from "./layouts/posthog.json";
import react from "./layouts/react.json";
import supabase from "./layouts/supabase.json";

/*
 * The stored diagrams the guides and comparisons describe (and the three
 * /architecture-examples opens with), as layouts for
 * the carved renderer (ArticleDiagram). Each JSON file is extractLayout()
 * (src/features/diagram/extract-layout.ts) run in Chromium over the stored
 * production diagram's Mermaid, rendered the way the repository page renders
 * it (laid out again with shared trunks when its connections bundle; see
 * src/components/mermaid-diagram.tsx), coordinates cut to one decimal. The text that describes a diagram (its
 * parts, groups and connections) must match its layout here: when a
 * diagram is regenerated, refresh the file and the text together.
 * GitDiagram's own is the home page's copy, so the site shows one diagram of
 * itself (`bun run home:layouts` refreshes it).
 */
export const ARTICLE_LAYOUTS: Record<string, CarvedLayout> = {
  "expressjs/express": express as CarvedLayout,
  "posthog/posthog": posthog as CarvedLayout,
  "supabase/supabase": supabase as CarvedLayout,
  "ahmedkhaleel2004/gitdiagram": gitdiagram as CarvedLayout,
  "django/django": django as CarvedLayout,
  "fastapi/fastapi": fastapi as CarvedLayout,
  "n8n-io/n8n": n8n as CarvedLayout,
  "facebook/react": react as CarvedLayout,
  "openai/codex": codex as CarvedLayout,
  "torvalds/linux": linux as CarvedLayout,
  "ollama/ollama": ollama as CarvedLayout,
};

export function articleLayout(repo: string): CarvedLayout {
  const layout = ARTICLE_LAYOUTS[repo];
  if (!layout) throw new Error(`No stored layout for ${repo}.`);
  return layout;
}
