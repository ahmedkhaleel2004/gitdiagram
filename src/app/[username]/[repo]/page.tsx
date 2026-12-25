import type { Metadata } from "next";
import { preload } from "react-dom";
import { permanentRedirect } from "next/navigation";
import { isPlaceholderRepo } from "~/lib/placeholder-repo";
import { isNoindexRepository } from "~/lib/noindex-repos";
import { JsonLd } from "~/components/json-ld";
import { RepositoryReadout } from "~/components/generation/repository-readout";
import { diagramReadout } from "~/features/diagram/readout";
import {
  repositoryJsonLd,
  repositoryMarkdownPath,
  repositoryPageDescription,
  repositoryPageTitle,
} from "~/features/seo/repository-page";
import { HIDDEN_FROM_GOOGLE } from "~/features/seo/google-index";
import { isGoogleDiagram } from "~/features/seo/reviewed-diagrams";
import { isRenamedRepository } from "~/features/seo/renamed-repos";
import { SITE_URL } from "~/lib/site";
import { repositoryName } from "~/lib/repository-name";
import { earlyStateScript } from "~/features/diagram/early-state";
import { storedLayoutPath } from "~/features/diagram/stored-layout";
import { prepareFirstDrawing } from "~/features/diagram/first-drawing";
import { keepCarvings } from "~/server/diagram-layout/carvings";
import {
  currentCarvingVersion,
  diagramChartHash,
  readStoredLayout,
} from "~/server/diagram-layout/store";
import { errorText, logEvent } from "~/server/log";
import {
  keepOnlyBriefly,
  readPublicDiagramState,
} from "~/server/storage/public-diagram-state";
import { readRelatedDiagrams } from "~/server/storage/related-diagrams-read";
import {
  languageHubFromIndex,
  readArchitectureHubs,
} from "~/server/storage/architecture-hubs-read";
import { readWalkthrough } from "~/server/walkthrough/store";
import { getRepoPagePath } from "~/server/storage/repo-page-cache";
import { CodeAhead } from "./code-ahead";
import { PlaceholderRepo, placeholderRepoMetadata } from "./placeholder-repo";
import RepoPageClient from "./repo-page-client";

type RepoPageProps = {
  params: Promise<{ username: string; repo: string }>;
};

// Successful generations invalidate the page on demand. Keep unchanged
// diagrams warm; this interval is only the fallback refresh.
export const revalidate = 21600;

export function generateStaticParams() {
  return [];
}

export async function generateMetadata({
  params,
}: RepoPageProps): Promise<Metadata> {
  const { username, repo } = await params;
  if (isPlaceholderRepo(username, repo)) return placeholderRepoMetadata;
  const repositoryPath = getRepoPagePath(username, repo);
  // The same read the page makes (deduplicated per request).
  const { state, failed } = await readPublicDiagramState(username, repo);
  const readout = state ? diagramReadout(state, username, repo) : null;
  // Spelled as GitHub does when the stored diagram knows ("microsoft/
  // TypeScript"); the address stays lowercase.
  const name = repositoryName(username, repo, state?.githubName);
  const image = {
    url: `${SITE_URL}${repositoryPath}/opengraph-image`,
    width: 1200,
    height: 630,
    alt: `${name.owner}/${name.repo} architecture diagram`,
  };
  const title = repositoryPageTitle(name.owner, name.repo);
  const description = repositoryPageDescription(name.owner, name.repo, readout);

  return {
    title,
    description,
    alternates: {
      canonical: repositoryPath,
      types: { "text/markdown": repositoryMarkdownPath(username, repo) },
    },
    // Nothing to read until a diagram is stored (a failed read says nothing,
    // so it never takes a page out of the index).
    // An opted-out repository (src/lib/noindex-repos.ts) stays out as well.
    ...((!state && !failed) || isNoindexRepository(username, repo)
      ? { robots: { index: false, follow: true } }
      : // Only the pages worth a search result are shown to Google
        // (src/features/seo/google-index.ts).
        state &&
          !(
            isGoogleDiagram(username, repo, state.stargazerCount, readout) &&
            !isRenamedRepository(username, repo)
          )
        ? { robots: HIDDEN_FROM_GOOGLE }
        : {}),
    openGraph: {
      title,
      description,
      url: `${SITE_URL}${repositoryPath}`,
      siteName: "GitDiagram",
      type: "article",
      images: [image],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      creator: "@ahmedkhaleel2004",
      images: [image],
    },
  };
}

// The streamed page (a hidden segment at the end of the body) in its
// place, before the footer, and no loading view: only without script. In
// Tailwind's base layer, where its own rule hides [hidden] (an important
// rule in a layer beats any outside one).
const NO_SCRIPT_PAGE = `@layer base {
  body > div[hidden][id^="S:"]:has([data-repository-workspace]) { display: block !important; order: 1; }
  body:has(> div[hidden][id^="S:"] [data-repository-workspace]) > footer { order: 2; }
  template[id^="B:"] + * { display: none !important; }
}`;

/**
 * The stored diagram's first drawing from its stored layout record, or
 * null (and the reason logged): the browser then draws as before.
 */
function firstDrawingOf(
  owner: string,
  repo: string,
  diagram: string,
  record: Awaited<ReturnType<typeof readStoredLayout>>,
) {
  const repository = `${owner}/${repo}`.toLowerCase();
  const reason = !record
    ? "not laid out yet"
    : record.chartHash !== diagramChartHash(diagram)
      ? "laid out for an older diagram"
      : null;
  if (reason) {
    logEvent("info", "diagram_layout.first_drawing_miss", {
      repository,
      reason,
    });
    return null;
  }
  const startedAt = performance.now();
  const prepared = prepareFirstDrawing(
    record!,
    diagram,
    currentCarvingVersion(),
  );
  if (!prepared.drawing) {
    logEvent("warn", "diagram_layout.first_drawing_miss", {
      repository,
      reason: prepared.problem,
    });
    return null;
  }
  logEvent("info", "diagram_layout.first_drawing", {
    repository,
    elapsed_ms: Math.round(performance.now() - startedAt),
    // Why the carvings were worked out here instead of read, if they were.
    ...(prepared.carved ? { carved: prepared.carved } : {}),
  });
  if (prepared.carved)
    keepCarvings(owner, repo, record!, prepared.drawing.candidates);
  return prepared.drawing;
}

export default async function Repo({ params }: RepoPageProps) {
  const { username, repo } = await params;
  if (username !== username.toLowerCase() || repo !== repo.toLowerCase()) {
    permanentRedirect(getRepoPagePath(username, repo));
  }
  // A copied example address (/user/repo): explain it, read nothing.
  if (isPlaceholderRepo(username, repo)) {
    return (
      <>
        <PlaceholderRepo username={username} repo={repo} />
        <CodeAhead>
          <RepoPageClient username={username} repo={repo} />
        </CodeAhead>
      </>
    );
  }
  // Without a stored state (none yet, or R2 failed) the client loads the
  // diagram itself, as it does for a new repo.
  // The related shard and the language hubs are read alongside the stored
  // state, not after it: a page nobody has opened waits for one storage
  // round trip instead of two. They are used only when there is a diagram.
  const relatedRead = readRelatedDiagrams(username, repo);
  const hubsRead = readArchitectureHubs().catch(() => null);
  // The stored diagram's layout, read alongside it too (it is kept by
  // repository, not by diagram): the page draws the diagram from it.
  const layoutRead = readStoredLayout(username, repo).catch((error) => {
    logEvent("warn", "diagram_layout.first_drawing_read_failed", {
      repository: `${username}/${repo}`,
      error: errorText(error),
    });
    return null;
  });
  // The longer explanation, which only some well-known repositories have.
  const walkthroughRead = readWalkthrough(username, repo);
  const { state } = await readPublicDiagramState(username, repo);
  const readout = state ? diagramReadout(state, username, repo) : null;
  const name = repositoryName(username, repo, state?.githubName);
  const [related, hubIndex, explained] = readout
    ? await Promise.all([relatedRead, hubsRead, walkthroughRead])
    : [null, null, null];
  if (explained?.error) await keepOnlyBriefly(explained.error);
  const hub = related ? languageHubFromIndex(related.language, hubIndex) : null;
  // The stored diagram, drawn into the page from its stored layout
  // (diagram-poster.tsx), so it shows at first paint.
  const firstDrawing = state?.diagram
    ? firstDrawingOf(username, repo, state.diagram, await layoutRead)
    : null;
  // Without one, its layout is fetched with the page's own code, so the
  // viewer can still draw without Mermaid or ELK.
  const storedLayout =
    state?.diagram && !firstDrawing
      ? storedLayoutPath(username, repo, diagramChartHash(state.diagram))
      : null;
  if (storedLayout)
    preload(storedLayout, { as: "fetch", crossOrigin: "anonymous" });

  return (
    <>
      {!state && (
        <script
          dangerouslySetInnerHTML={{
            __html: earlyStateScript(username, repo),
          }}
        />
      )}
      {firstDrawing && (
        // Without script, React's streamed page never takes the loading
        // view's place (loading.tsx): show it, so the diagram drawn into
        // it (diagram-poster.tsx) is seen.
        <noscript>
          <style>{NO_SCRIPT_PAGE}</style>
        </noscript>
      )}
      <JsonLd
        data={repositoryJsonLd({
          owner: name.owner,
          repo: name.repo,
          description: repositoryPageDescription(
            name.owner,
            name.repo,
            readout,
          ),
          readout,
          hub,
        })}
      />
      <RepoPageClient
        key={`${username.toLowerCase()}/${repo.toLowerCase()}`}
        username={username}
        repo={repo}
        initialState={state}
        storedLayout={storedLayout}
        firstDrawing={firstDrawing}
        readout={
          readout ? (
            <RepositoryReadout
              owner={username}
              repo={repo}
              name={name}
              readout={readout}
              markdownPath={repositoryMarkdownPath(username, repo)}
              related={related}
              hubPath={hub?.path}
              walkthrough={explained?.walkthrough}
            />
          ) : undefined
        }
      />
    </>
  );
}
