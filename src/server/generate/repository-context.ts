import type { GithubData } from "./github";
import type { AIProvider } from "./model-config";

export const MAX_SOURCE_FILES = 12;
// Framework entry points can be large (FastAPI routing, editor controllers).
// Read them within a byte bound, then excerpt into the unchanged model budget.
export const MAX_SOURCE_FILE_BYTES = 512_000;
const MAX_README_BLOCK_LINES = 6;
// Of a README this long only the start is condensed: enough to fill the budget.
const MAX_README_READ = 30_000;

// The lookahead at the end keeps the work in step with the path's length.
const EXCLUDED =
  /(^|\/)(?:\.[^/]+|tests?|specs?|__tests__|__mocks__|mocks?|testdata|testing|fixtures?|e2e|cypress|examples?(?:_src)?|samples?|demos?|playgrounds?|stories|storybook|docs?(?:_src)?|tutorials?(?:_src)?|documentation|bench|benchmarks?|vendor|vendored|deps|externals?|third_party|node_modules|dist|build|generated|__generated__|compiled|flow-typed|typings|migrations?|alembic|assets|locales?|translations?)(\/|$)|(?:\.test(?:-d)?|\.spec|\.generated|\.min|\.bundle|\.stories|\.designer)\.|(?:_pb2(?:_grpc)?\.py|\.pb(?:\.gw)?\.go|\.g\.(?:cs|dart)|\.freezed\.dart)$|(?:^|\/)(?:zz_generated[^/]*|(?:jquery|bootstrap|echarts|codemirror|tinymce|ckeditor)[-.\w]*\.(?:js|d\.ts))$|(?:^|\/)(?:test\.[^/]+|bench(?:mark|marker)?\.[^/]+|test_[^/]+|[^/]+_(?:tests?|specs?)\.(?:(?!_(?:tests?|specs?)\.[^/])[^/])+)$/i;
// "jvmTest/", "AlamofireTests/", "CallTest.kt": the capital tells a test from
// a word that ends in it.
const TEST_NAME =
  /(?:^|\/)(?:[^/]*[a-z0-9._-](?:Tests?|Specs?)|[^/]*-tests?|[^/]*test(?:ing)?-(?:support|utils?))(?:\/|\.(?:kt|java|swift|cs|scala|php|dart|groovy)$)/;
// Module files that often only declare or re-export their siblings.
const BARREL = /(?:^|\/)(?:index|mod|__init__)\.(?!html?$)[^/]+$/i;
const SOURCE =
  /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|kts|swift|cs|cpp|cc|c|h|hpp|rb|php|ex|exs|scala|sc|clj[cs]?|dart|lua|jl|r|vue|svelte|astro|proto|graphql|mm?|zig|odin|nim|hs|ml|fs|erl|sol|cu|cuh|metal|glsl|wgsl|asm|sv|v|vhdl?|pl|pm|vb|pas|f90|gd|ino|tf|y|l)$/i;
const MANIFEST =
  /(?:^|\/)(?:package\.json|Cargo\.toml|go\.mod|pyproject\.toml|requirements\.txt|build\.gradle(?:\.kts)?|mix\.exs|composer\.json|Gemfile|CMakeLists\.txt)$/i;
const PACKAGE_NAME = /(?:^|\/)(?:package\.json|Cargo\.toml|go\.mod)$/;
const SENSITIVE =
  /secret|credential|password|private[_-]?key|(?:^|\/)\.env|\.(?:pem|key|p12|pfx)$/i;

export function isManifestPath(path: string): boolean {
  return MANIFEST.test(path);
}

// Laravel keeps its whole front end in resources/assets/.
const FRONT_END = /(^|\/)resources\/assets\//;
// Folders of a Java package are names, not places: "com.example.demo" is what
// Spring's own starter calls a new project.
const JVM_PACKAGE = /((?:^|\/)src\/main\/(?:java|kotlin|scala)\/)(?:[^/]+\/)*/;

export function isArchitectureSource(path: string): boolean {
  return (
    !EXCLUDED.test(
      path.replace(JVM_PACKAGE, "$1").replace(FRONT_END, "$1resources/"),
    ) &&
    !TEST_NAME.test(path) &&
    !SENSITIVE.test(path) &&
    (SOURCE.test(path) || MANIFEST.test(path))
  );
}

// What a repository with hardly any code is made of: a static site, a
// notebook, a few scripts, or only documents.
const PAGE = /\.(?:html?|ipynb|sh|bash|zsh|ps1|bat|sql)$/i;
const DOCUMENT = /\.(?:md|mdx|markdown|rst|rmd|qmd|tex|adoc)$/i;
const NOT_A_DOCUMENT =
  /(?:^|\/)(?:readme|license|licence|changelog|contributing|code_of_conduct|security)(?:\.[^/]+)?$/i;
const EXCLUDED_ANYWHERE =
  /(?:^|\/)(?:\.[^/]+|tests?|vendor|third_party|node_modules|dist|build|site-packages)(?:\/|$)|\.min\./i;
const FEW_CODE_FILES = 8;
const FEW_SOURCES = 20;

export interface ReadingRules {
  isSource: (path: string) => boolean;
  /** Hardly any code: the model is told what else there is to draw. */
  isSmall: boolean;
  mapCharacters: number;
  /** Code excerpts get what the map leaves of this. */
  codeCharacters: number;
  readmeCharacters: number;
}

/** How much of a repository is shown, in characters. */
export interface ReadingLimits {
  sourceCharacters: number;
  readmeCharacters: number;
  treeCharacters: number;
}

/** For the video writers, who quote real code on screen. */
export const VIDEO_READING_LIMITS: ReadingLimits = {
  sourceCharacters: 48_000,
  readmeCharacters: 8_500,
  treeCharacters: 24_000,
};

const rulesByTree = new WeakMap<object, ReadingRules>();

/**
 * What counts as source in this repository, and how much of it is shown. With
 * under eight code files its pages, notebooks and scripts count too, and with
 * none of those its documents. Shown only a file list, GPT-6 Luna drew the
 * parts of such a repository and not one arrow.
 *
 * Ten times more code drew no better diagram of a large repository, but a small
 * one is mostly its code and its README (experiments/diagram-compact).
 */
export function readingRules(pathTypes: GithubData["pathTypes"]): ReadingRules {
  const known = rulesByTree.get(pathTypes);
  if (known) return known;
  let code = 0;
  let sources = 0;
  const pages: string[] = [];
  const documents: string[] = [];
  for (const [path, type] of pathTypes) {
    if (type !== "blob") continue;
    if (isArchitectureSource(path)) {
      sources++;
      if (!MANIFEST.test(path)) code++;
    } else if (!EXCLUDED_ANYWHERE.test(path) && !SENSITIVE.test(path)) {
      if (PAGE.test(path)) pages.push(path);
      else if (DOCUMENT.test(path) && !NOT_A_DOCUMENT.test(path))
        documents.push(path);
    }
  }
  const extra = new Set(
    code >= FEW_CODE_FILES ? [] : code || pages.length ? pages : documents,
  );
  const few = sources + extra.size <= FEW_SOURCES;
  const rules = {
    isSource: (path: string) => isArchitectureSource(path) || extra.has(path),
    isSmall: code < FEW_CODE_FILES,
    mapCharacters: code < FEW_CODE_FILES ? 3_000 : 2_250,
    codeCharacters: few ? 5_000 : 0,
    // With nothing else to show, the README is the repository.
    readmeCharacters: !sources && !extra.size ? 5_000 : few ? 2_000 : 600,
  };
  rulesByTree.set(pathTypes, rules);
  return rules;
}

const DOCUMENT_WORTH = 1;
const PAGE_WORTH = 2;
// Any source file is worth more than any page, whatever its name costs it.
const SOURCE_WORTH = 1_000;

/**
 * How much a file may be needed, before the whole tree is known: enough to
 * choose what to keep while a repository's archive goes by. 0 is never.
 */
export function readingWorth(path: string, size: number): number {
  if (/^(?:\.github\/|docs\/)?readme(?:\.[a-z0-9]+)?$/i.test(path))
    return size <= 1_000_000 ? 2 * SOURCE_WORTH : 0;
  if (size > maxSourceBytes(path)) return 0;
  // Without the names of its packages, nothing says which one uses which.
  if (PACKAGE_NAME.test(path) && isArchitectureSource(path) && size < 60_000)
    return 1.5 * SOURCE_WORTH;
  if (isArchitectureSource(path))
    return (
      SOURCE_WORTH + score(path) + 2 * Math.min(8, Math.log2(1 + size / 1000))
    );
  if (EXCLUDED_ANYWHERE.test(path) || SENSITIVE.test(path)) return 0;
  if (PAGE.test(path)) return PAGE_WORTH;
  return DOCUMENT.test(path) && size < 100_000 ? DOCUMENT_WORTH : 0;
}

/** Notebooks carry their outputs, pictures included, beside a little code. */
export function maxSourceBytes(path: string): number {
  return /\.ipynb$/i.test(path) ? 2_000_000 : MAX_SOURCE_FILE_BYTES;
}

function score(path: string): number {
  const name = path.split("/").at(-1) ?? path;
  let value = 20 - path.split("/").length;
  if (MANIFEST.test(path)) value += path.includes("/") ? 5 : 45;
  if (/^(?:main|apps?|server|applications?|Program)\./i.test(name)) value += 28;
  // File-based frameworks put the actual request boundary in singular route
  // files. Without this, generic client helpers crowd out the product's API.
  if (/^(?:route|\+server|\+page\.server)\.[cm]?[jt]sx?$/i.test(name))
    value += 32;
  if (/page-client\.[cm]?[jt]sx?$/i.test(name)) value += 22;
  // A file-based app's own screen, not just its API routes.
  if (/^page\.[jt]sx$/i.test(name)) value += 16;
  if (/^use[A-Z].*\.[cm]?[jt]sx?$/.test(name)) value += 22;
  if (/^(?:index|lib|mod)\./i.test(name))
    value += path.split("/").length <= 3 ? 22 : 2;
  if (
    /(?:controller|manager|routes|query|ingest|search|auth|parser|context|session|templating)/i.test(
      name,
    )
  )
    value += 10;
  if (
    /(?:webhook|router|routes|routing|handler|controller|tasks|worker|review_service|rag_service|llm_service|embedding_service|pipeline|engine|manager|repository|storage|database|client|service)/i.test(
      name,
    )
  )
    value += 22;
  if (
    /(?:pipeline|engine|orchestrat|review|retriev|embedding|inference|llm|rag|query|ingest)/i.test(
      name,
    )
  )
    value += 18;
  if (/(?:config|types|constants|utils|helpers|schema|models)/i.test(name))
    value -= 6;
  if (/(?:analytics|telemetry|instrumentation|logger|logging)/i.test(name))
    value -= 25;
  if (/(?:^|\/)(?:healthz?|readyz?|livez?)(?:\/|\.)/i.test(path)) value -= 30;
  if (/(?:^|\/)scripts?\//i.test(path)) value -= 35;
  if (/^(?:testclient|conftest)\./i.test(name)) value -= 35;
  if (/(?:activity|service)\.(?:kt|java)$/i.test(name)) value += 18;
  if (/^I[A-Z].*\.(?:java|kt|cs)$/.test(name) || /\.d\.ts$/.test(name))
    value -= 20;
  return value;
}

const MANY_TIES = 8;

type SourceCandidate = {
  path: string;
  directory: string;
  /** The directory's first two segments: sibling route folders share one. */
  area: string;
  score: number;
  /** The score with the size adjustments, before the diversity penalty. */
  base: number;
  manifest: boolean;
};

/**
 * The place of each candidate among those of the same priority: locale order,
 * then (for paths that compare equal) higher score and the tree's own order,
 * which is where a stable sort of the candidates would have left them.
 */
function placesByPath(candidates: readonly SourceCandidate[]): Uint32Array {
  const places = new Uint32Array(candidates.length);
  candidates
    .map((candidate, index) => ({ candidate, index }))
    .sort(
      (a, b) =>
        a.candidate.path.localeCompare(b.candidate.path) ||
        b.candidate.score - a.candidate.score ||
        a.index - b.index,
    )
    .forEach(({ index }, place) => (places[index] = place));
  return places;
}

/**
 * Source files in the order their names say they are worth reading, when
 * nothing of them has been read yet.
 */
export function rankSourcePaths(
  data: Pick<GithubData, "pathTypes" | "sourceBlobs">,
  limit: number,
): string[] {
  // Scores are fixed per path, so they are computed once; each pick is then
  // one pass over the candidates (in tree order) with only the diversity
  // penalty changing between picks.
  const { isSource } = readingRules(data.pathTypes);
  const candidates: SourceCandidate[] = [];
  for (const [path, type] of data.pathTypes) {
    const size = data.sourceBlobs?.get(path)?.size;
    if (
      type !== "blob" ||
      !isSource(path) ||
      (size !== undefined && size > maxSourceBytes(path))
    )
      continue;
    const value = score(path);
    const directory = path.includes("/")
      ? path.slice(0, path.lastIndexOf("/"))
      : "";
    candidates.push({
      path,
      directory,
      area: directory.split("/").slice(0, 2).join("/"),
      score: value,
      base:
        value -
        // Empty package barrels and tiny wrappers should not crowd out
        // substantial runtime modules; size is only a modest tie-breaker.
        (size !== undefined && size < 250 ? 15 : 0) -
        // A small mod.rs/index/__init__ usually only names its siblings,
        // which the tree already shows; the siblings hold the behavior.
        (size !== undefined && size < 2000 && BARREL.test(path) ? 18 : 0) +
        Math.min(10, Math.log2(1 + (size ?? 0) / 1000)),
      manifest: MANIFEST.test(path),
    });
  }
  const selected: string[] = [];
  // A soft diversity penalty lets important siblings coexist while keeping
  // another subsystem's entry point ahead of an inventory of helper files.
  // The area penalty stops one family of folders (app/api/*/route.ts, one
  // folder per route) from taking every slot from the UI and libraries.
  // Priorities are kept per candidate and recomputed only for the picked
  // file's directory and area, so each pick is a plain scan.
  const priorities = candidates.map((candidate) => candidate.base);
  // How many of its directory and of its area have been picked.
  const besideIt = new Uint32Array(candidates.length);
  const aroundIt = new Uint32Array(candidates.length);
  const byGroup = new Map<string, number[]>();
  candidates.forEach((candidate, index) => {
    for (const key of [`d:${candidate.directory}`, `a:${candidate.area}`]) {
      const members = byGroup.get(key);
      if (members) members.push(index);
      else byGroup.set(key, [index]);
    }
  });
  const taken = new Uint8Array(candidates.length);
  let manifests = 0;
  // Comparing paths is slow: after many ties they are put in order once.
  let places: Uint32Array | null = null;
  let ties = 0;
  const isAhead = (index: number, best: number): boolean => {
    const by = priorities[index]! - priorities[best]!;
    if (by) return by > 0;
    if (!places && ++ties > MANY_TIES * candidates.length)
      places = placesByPath(candidates);
    if (places) return places[index]! < places[best]!;
    const [a, b] = [candidates[index]!, candidates[best]!];
    const order = a.path.localeCompare(b.path);
    return order ? order < 0 : a.score > b.score;
  };
  while (selected.length < limit) {
    let best = -1;
    for (let index = 0; index < candidates.length; index++) {
      if (taken[index] || (candidates[index]!.manifest && manifests >= 1))
        continue;
      if (best === -1 || isAhead(index, best)) best = index;
    }
    if (best === -1) break;
    const picked = candidates[best]!;
    taken[best] = 1;
    selected.push(picked.path);
    if (picked.manifest) manifests++;
    for (const index of byGroup.get(`d:${picked.directory}`) ?? [])
      besideIt[index]!++;
    for (const index of byGroup.get(`a:${picked.area}`) ?? []) {
      aroundIt[index]!++;
      priorities[index] =
        candidates[index]!.base - 5 * besideIt[index]! - 3 * aroundIt[index]!;
    }
  }
  return selected;
}

/**
 * The README's words without what only a browser shows: badges, images, HTML,
 * link targets and comments. Tables of numbers and long code samples say
 * little about how the parts fit, so only their first lines stay.
 */
export function condenseReadme(readme: string): string {
  const text = readme
    .replace(/\r/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/!\[[^\]\n]*\](?:\([^)\n]*\)|\[[^\]\n]*\])/g, "")
    .replace(/\[([^\]\n]*)\](?:\([^)\n]*\)|\[[^\]\n]*\])/g, "$1")
    .replace(/^[\t ]*\[[^\]\n]+\]:[^\n]*$/gm, "")
    .replace(/<\/?[a-z][^>\n]*>/gi, "")
    .replace(/^[\t ]*(?:[-=*_][\t ]*){3,}$/gm, "");
  const kept: string[] = [];
  let fence = false;
  let run = 0;
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    if (/^\s*(?:```|~~~)/.test(line)) {
      fence = !fence;
      run = 0;
      continue;
    }
    if (!line.trim()) continue;
    run = fence || /^\s*\|/.test(line) ? run + 1 : 0;
    if (run <= MAX_README_BLOCK_LINES) kept.push(line);
  }
  return kept.join("\n");
}

// Sections that say how to get or help the project, not what it does.
const README_ASIDE =
  /sponsor|backer|support|donat|licen[cs]e|contribut|install|set-?up|requirement|prerequisite|getting started|quick ?start|change ?log|release|credit|acknowledg|author|contact|community|star history|contents|road ?map|badge|screenshot|faq|troubleshoot|translation|security|testing|deploy/i;
const README_TELLING =
  /how|architect|overview|about|what|feature|structure|design|component|pipeline|flow|introduction|module|function|usage|api|endpoint|agent|model|data/i;

/**
 * What a README says about the product, in `budget` characters: its opening,
 * then the sections on what it does and how it is built, then the rest. The
 * plain start of one was often its sponsors.
 */
export function digestReadme(readme: string, budget: number): string {
  const sections: Array<{ heading: string; lines: string[] }> = [
    { heading: "", lines: [] },
  ];
  for (const line of condenseReadme(readme.slice(0, MAX_README_READ)).split(
    "\n",
  )) {
    const heading = /^#{1,6}\s+(.*)$/.exec(line)?.[1];
    if (heading === undefined) sections.at(-1)!.lines.push(line);
    else sections.push({ heading, lines: [line] });
  }
  // The title's own text opens the README; a title alone says nothing.
  const first = sections.findIndex(({ heading, lines }) =>
    lines.some((line, index) => (index || !heading) && line.length > 40),
  );
  const rank = ({ heading }: { heading: string }, index: number) =>
    README_ASIDE.test(heading)
      ? 3
      : index <= first
        ? 0
        : README_TELLING.test(heading)
          ? 1
          : 2;
  const chosen = sections
    .map((section, index) => ({ section, index, rank: rank(section, index) }))
    .filter(({ section }) => section.lines.length > 1 || !section.heading)
    .sort((a, b) => a.rank - b.rank || a.index - b.index);
  const kept: Array<{ index: number; text: string }> = [];
  let left = budget;
  for (const { section, index, rank: worth } of chosen) {
    if (left < 60 || (worth === 3 && kept.length)) break;
    // No section takes everything: a long opening leaves room for the features.
    const share = worth === 0 ? Math.max(200, budget * 0.45) : budget * 0.5;
    const text = section.lines
      .map((line) => (worth === 0 ? line : line.slice(0, 160)))
      .join("\n")
      .trim()
      .slice(0, Math.min(left, share));
    if (!text) continue;
    kept.push({ index, text });
    left -= text.length + 1;
  }
  return kept
    .sort((a, b) => a.index - b.index)
    .map(({ text }) => text)
    .join("\n");
}

/**
 * Paths grouped by folder: "httpx/: _api.py _auth.py", and a folder shown
 * without files as "docs/". The same list costs about half the tokens of one
 * full path per line.
 */
function groupPathsByFolder(
  paths: readonly string[],
  isFolder: (path: string) => boolean,
): string {
  const folders = new Map<string, string[]>();
  for (const path of paths) {
    if (isFolder(path)) {
      if (!folders.has(path)) folders.set(path, []);
      continue;
    }
    const cut = path.lastIndexOf("/");
    const folder = cut < 0 ? "" : path.slice(0, cut);
    const files = folders.get(folder);
    if (files) files.push(path.slice(cut + 1));
    else folders.set(folder, [path.slice(cut + 1)]);
  }
  return [...folders]
    .filter(
      ([folder, files]) =>
        files.length ||
        // A folder whose own folders are listed says nothing more.
        ![...folders.keys()].some((other) => other.startsWith(`${folder}/`)),
    )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([folder, files]) =>
      files.length
        ? `${folder ? `${folder}/` : "(root)"}: ${files.sort().join(" ")}`
        : `${folder}/`,
    )
    .join("\n");
}

/** What the video writers read of a repository beside its code. */
export function prepareRepositoryContext(
  data: GithubData,
  limits: ReadingLimits,
) {
  const selectedPaths = rankSourcePaths(data, MAX_SOURCE_FILES);
  const allPaths = data.fileTree.split("\n");
  const { isSource } = readingRules(data.pathTypes);
  const { readmeCharacters } = limits;
  const runtimePaths = allPaths.filter(isSource);
  // Large code repositories do not need test/asset inventories in the model
  // prompt. Keep the original tree for small or primarily non-code projects.
  const contextPaths = runtimePaths.length > 40 ? runtimePaths : allPaths;
  // The chosen files are named beside it, so when the budget is
  // short the tree spends it on what they leave out: the folders, the
  // outermost first, then the other files.
  const named = new Set(selectedPaths);
  const depth = (path: string) => path.split("/").length;
  const sourceFolders = new Set<string>();
  for (const path of runtimePaths)
    for (
      let cut = path.lastIndexOf("/");
      cut > 0 && !sourceFolders.has(path.slice(0, cut));
      cut = path.lastIndexOf("/", cut - 1)
    )
      sourceFolders.add(path.slice(0, cut));
  const ordered = [
    ...new Set([
      ...allPaths
        .filter(
          (path) =>
            data.pathTypes.get(path) === "tree" &&
            (sourceFolders.has(path) ||
              (contextPaths === allPaths && !EXCLUDED.test(path))),
        )
        .sort((a, b) => depth(a) - depth(b)),
      ...runtimePaths.filter((path) => !named.has(path)),
      ...contextPaths,
    ]),
  ];
  // Counted as they are written: a file costs its name, and a folder its path once.
  const paths: string[] = [];
  const opened = new Set<string>();
  let characters = 0;
  for (const path of ordered) {
    const folder =
      data.pathTypes.get(path) === "tree"
        ? path
        : path.slice(0, Math.max(0, path.lastIndexOf("/")));
    const cost =
      (folder === path ? 0 : path.length - folder.length) +
      (opened.has(folder) ? 0 : folder.length + 3);
    if (characters + cost > limits.treeCharacters) continue;
    paths.push(path);
    opened.add(folder);
    characters += cost;
  }
  const readme = condenseReadme(data.readme.slice(0, MAX_README_READ));
  return {
    selectedPaths,
    fileTree: groupPathsByFolder(
      paths,
      (path) => data.pathTypes.get(path) === "tree",
    ),
    readme:
      readme.length > readmeCharacters
        ? `${readme.slice(0, readmeCharacters)}\n[README excerpt ends here.]`
        : readme,
    // GitHub's own partial listing counts too: the tree excerpt may then
    // miss parts of the repository even when every listed path fits.
    treeTruncated:
      Boolean(data.treeTruncated) || paths.length < allPaths.length,
  };
}

export function selectAnalysisModel(params: {
  provider: AIProvider;
  model: string;
  apiKey?: string;
}): string {
  // Honor the configured model for every stage; never silently escalate cost.
  return params.model;
}
