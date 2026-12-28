import {
  DESIGNER_ACTIONS,
  DESIGNER_KINDS,
  SHOT_ICONS,
  SHOT_TONES,
  SHOT_TRANSITIONS,
  type ShotAction,
  type ShotBeat,
  type ShotElement,
  type ShotPlan,
} from "~/features/explainer/types";
import { parseLayout, solveLayout } from "./layout";
import type { Script } from "./script";
import {
  clip,
  normalizeShotId,
  normalizeWord,
  plainText as text,
  records as list,
  wholeWordAccents,
  withoutStrangeAddresses,
  type PlanRepositoryFacts,
} from "./text";

// The designers' shots, merged into the script and checked against the
// repository before anything reaches the stage.

type Json = Record<string, unknown>;
const strings = (value: unknown, max: number, limit: number): string[] =>
  (Array.isArray(value) ? value : [])
    .slice(0, max)
    .map((item) => clip(item, limit));
const numericValue = (value: unknown) => {
  const raw = text(value).trim();
  return raw && Number.isFinite(Number(raw)) ? Number(raw) : null;
};
const words = (sentence: string) =>
  sentence.split(/\s+/).map(normalizeWord).filter(Boolean);

// More than a beat can show; a designer asking for more loses the rest.
const MAX_ELEMENTS_PER_BEAT = 12;
const MAX_ACTIONS_PER_BEAT = 16;
// Warnings are stored in the public artifact; past this only a count is kept.
const MAX_WARNINGS = 50;

/** A warning list that stops growing at MAX_WARNINGS. */
class Warnings {
  readonly list: string[] = [];
  private dropped = 0;
  push(warning: string) {
    if (this.list.length >= MAX_WARNINGS) this.dropped++;
    else this.list.push(warning);
  }
  done(): string[] {
    return this.dropped
      ? [...this.list, `…and ${this.dropped} more warnings`]
      : this.list;
  }
}

/** The one cue rule: the first word, normalized, if this beat speaks it. */
function cueWord(value: unknown, narration: string): string | null {
  const word = words(text(value))[0];
  if (!word) return "";
  return words(narration).includes(word) ? word : null;
}

// A designer numbers tree rows before unknown paths are dropped; this maps each
// original row (1-based) to the row it became, so highlights land on the right one.
const treeRowMaps = new WeakMap<ShotElement, Map<number, number>>();

function remapRows(rows: number[], map: Map<number, number>): number[] {
  return rows.flatMap((row) => {
    const kept = map.get(row);
    return kept ? [kept] : [];
  });
}

function normalizeElement(
  raw: Json,
  narration: string,
  facts: PlanRepositoryFacts,
  warnings: Warnings,
  where: string,
): ShotElement | null {
  const kind = text(raw.kind) as (typeof DESIGNER_KINDS)[number];
  if (!DESIGNER_KINDS.includes(kind)) return null;
  const id = normalizeShotId(raw.id) || kind;
  const at = cueWord(raw.at, narration);
  if (at === null)
    warnings.push(`cue "${text(raw.at)}" not in narration (${where})`);
  // Placed by the scene's layout (see layOut); the engine routes arrows.
  const element: ShotElement = {
    id,
    kind,
    at: at ?? "",
    x: 0,
    y: 0,
    w: 0,
    h: 0,
  };
  if (kind === "arrow")
    return {
      ...element,
      from: normalizeShotId(raw.from),
      to: normalizeShotId(raw.to),
      label: clip(raw.label, 18),
      dashed: Boolean(raw.dashed),
      flow: Boolean(raw.flow),
    };
  const tone = SHOT_TONES.includes(text(raw.tone)) ? text(raw.tone) : "plain";
  switch (kind) {
    case "heading":
      element.text = wholeWordAccents(clip(raw.text, 60));
      break;
    case "text":
      element.text = clip(raw.text, 120);
      element.size = ["s", "m", "l"].includes(text(raw.size))
        ? text(raw.size)
        : "m";
      element.tone = ["ink", "muted", "accent"].includes(text(raw.tone))
        ? text(raw.tone)
        : "ink";
      element.mono = Boolean(raw.mono);
      break;
    case "code": {
      const lines = (Array.isArray(raw.lines) ? raw.lines : [])
        .slice(0, 16)
        .map((line) => {
          const clean = text(line).replace(/\t/g, "  ").replace(/\s+$/, "");
          return clean.length > 72 ? clean.slice(0, 71) + "…" : clean;
        });
      // Indentation every line shares only narrows the panel's type.
      const indent = Math.min(
        ...lines
          .filter((line) => line.trim() && line.trim() !== "…")
          .map((line) => /^ */.exec(line)![0].length),
      );
      if (Number.isFinite(indent) && indent > 0)
        lines.forEach((line, i) => {
          lines[i] = line.startsWith(" ".repeat(indent))
            ? line.slice(indent)
            : line.trimStart();
        });
      element.title = clip(raw.title, 60);
      element.lines = lines;
      element.focus = numbers(raw.focus, lines.length);
      break;
    }
    case "terminal":
      element.title = clip(raw.title, 40);
      element.lines = strings(raw.lines, 10, 72);
      break;
    case "box":
      element.label = clip(raw.label, 28);
      element.sub = clip(raw.sub, 36);
      element.icon = SHOT_ICONS.includes(text(raw.icon))
        ? text(raw.icon)
        : "none";
      element.tone = tone;
      break;
    case "chip":
      element.text = clip(raw.text, 28);
      element.tone = tone;
      break;
    case "file": {
      const path = resolvePath(facts, text(raw.path));
      if (!path) {
        // A file card claims the file exists; one the tree lacks is dropped.
        warnings.push(`dropped file ${text(raw.path)} not in repo (${where})`);
        return null;
      }
      element.path = displayPath(path);
      break;
    }
    case "tree": {
      const paths: string[] = [];
      const rowMap = new Map<number, number>();
      (Array.isArray(raw.paths) ? raw.paths : [])
        .slice(0, 10)
        .forEach((value, index) => {
          const path = resolvePath(facts, text(value));
          if (!path) {
            warnings.push(`dropped unknown path ${text(value)} (${where})`);
            return;
          }
          paths.push(displayPath(path));
          rowMap.set(index + 1, paths.length);
        });
      if (!paths.length) {
        warnings.push(`dropped tree ${id} with no known paths (${where})`);
        return null;
      }
      element.paths = paths;
      element.focus = remapRows(numbers(raw.focus, 10), rowMap);
      treeRowMaps.set(element, rowMap);
      break;
    }
    case "table":
      element.columns = strings(raw.columns, 4, 24);
      element.rows = (Array.isArray(raw.rows) ? raw.rows : [])
        .slice(0, 6)
        .map((row) => strings(row, 4, 24));
      break;
    case "bars": {
      const bars = list(raw.items)
        .slice(0, 6)
        .flatMap((item) => {
          const value = numericValue(item.value);
          if (value === null) {
            warnings.push(`dropped bar without a value (${where})`);
            return [];
          }
          return [{ label: clip(item.label, 20), value }];
        });
      if (!bars.length) return null;
      element.items = bars;
      element.unit = clip(raw.unit, 6);
      break;
    }
    case "number":
      element.value = numericValue(raw.value);
      if (element.value === null) {
        warnings.push(`dropped number without a value (${where})`);
        return null;
      }
      element.prefix = clip(raw.prefix, 3);
      element.suffix = clip(raw.suffix, 6);
      element.label = clip(raw.label, 32);
      break;
    case "stamp":
      element.text = clip(raw.text, 14);
      element.tone = tone;
      break;
    case "browser":
      element.url = clip(raw.url, 60);
      break;
    case "request":
      element.method = clip(raw.method, 7).toUpperCase() || "GET";
      element.url = clip(raw.url, 60);
      element.status = numericValue(raw.status);
      element.lines = strings(raw.lines, 6, 60);
      break;
    case "list":
      element.items = strings(raw.items, 5, 48);
      break;
    case "image":
      // Only a picture stored with the film; anything else is dropped.
      if (!facts.images?.includes(text(raw.src))) {
        warnings.push(`dropped unknown picture ${text(raw.src)} (${where})`);
        return null;
      }
      element.src = text(raw.src);
      element.fit = text(raw.fit) === "cover" ? "cover" : "contain";
      break;
  }
  withoutStrangeAddressesOnScreen(
    element,
    facts.material ?? facts.sourceText,
    warnings,
    where,
  );
  return element;
}

/** What can carry the opening on its own, after repository checks and clipping. */
function subject(element: ShotElement): boolean {
  const hasText = (value: unknown) => !!text(value).trim();
  const hasLines = (value: unknown) =>
    Array.isArray(value) && value.some(hasText);
  switch (element.kind) {
    case "arrow":
    case "browser": // A frame still needs something inside it.
      return false;
    case "heading":
    case "text":
    case "chip":
    case "stamp":
      return hasText(element.text);
    case "box":
      return hasText(element.label) || hasText(element.sub);
    case "terminal":
    case "code":
      return hasLines(element.lines);
    case "request":
      return hasText(element.url) || hasLines(element.lines);
    case "list":
      return hasLines(element.items);
    case "bars":
      return list(element.items).some((item) => hasText(item.label));
    case "table":
      return (
        hasLines(element.columns) ||
        (Array.isArray(element.rows) && element.rows.some(hasLines))
      );
    default:
      return true;
  }
}

/** Check a designer's reply before spending the scene's retry. */
export function hasSceneSubject(
  shot: Json | undefined,
  narration: string,
  facts: PlanRepositoryFacts,
): boolean {
  const warnings = new Warnings();
  return list(shot?.elements)
    .slice(0, MAX_ELEMENTS_PER_BEAT)
    .some((raw) => {
      const element = normalizeElement(
        raw,
        narration,
        facts,
        warnings,
        "opening",
      );
      return element && subject(element);
    });
}

/** Check the finished panel, including lines typed into it on later beats. */
function checkCode(beats: ShotBeat[], source: string, warnings: Warnings) {
  const actions = beats.flatMap((beat) => beat.actions);
  for (const beat of beats) {
    for (const element of beat.elements) {
      if (element.kind !== "code") continue;
      const lines = [
        ...(element.lines as string[]),
        ...actions
          .filter((a) => a.do === "type" && a.target.includes(element.id))
          .map((a) => text(a.line)),
      ]
        .map((line) => line.trim().replace(/…$/, ""))
        .filter(Boolean);
      const verbatim = lines.filter((line) => source.includes(line));
      if (verbatim.length === lines.length) continue;
      warnings.push(
        `code not verbatim (${verbatim.length}/${lines.length}) in ${beat.scene}/${element.id}`,
      );
      element.title = `${clip(element.title, 46) || "code"} · simplified`;
    }
  }
}

// Every on-screen field that can carry free text.
const SCREEN_TEXT = ["text", "label", "sub", "title", "url"] as const;
const SCREEN_LINES = ["lines", "items", "columns"] as const;

/**
 * The narration's web-address rule (withoutStrangeAddresses), applied to what
 * the element shows: a text naming an address the repository never mentions
 * loses that sentence, and a list keeps its length (the line is emptied) so
 * line and row numbers still point at the same entries.
 */
function withoutStrangeAddressesOnScreen(
  element: ShotElement,
  known: string,
  warnings: Warnings,
  where: string,
) {
  let removed = false;
  const clean = (value: unknown) => {
    if (typeof value !== "string") return value;
    const kept = withoutStrangeAddresses(value, known);
    if (kept !== value) removed = true;
    return kept;
  };
  for (const key of SCREEN_TEXT)
    if (key in element) element[key] = clean(element[key]);
  for (const key of SCREEN_LINES)
    if (Array.isArray(element[key]))
      element[key] = (element[key] as unknown[]).map((item) =>
        item && typeof item === "object"
          ? { ...item, label: clean((item as Json).label) }
          : clean(item),
      );
  if (Array.isArray(element.rows))
    element.rows = (element.rows as unknown[][]).map((row) => row.map(clean));
  if (removed)
    warnings.push(
      `removed an unknown web address from ${element.id} (${where})`,
    );
}

function numbers(value: unknown, max: number): number[] {
  return (Array.isArray(value) ? value : [])
    .map((item) => Math.trunc(Number(item)))
    .filter((n) => n >= 1 && n <= max)
    .slice(0, 8);
}

function pathExists(facts: PlanRepositoryFacts, clean: string) {
  return (
    clean === "" ||
    facts.paths.some(
      (known) => known === clean || known.startsWith(`${clean}/`),
    )
  );
}

/**
 * The real path a designer meant, checked before anything is clipped. Designers
 * often shorten a deep path to its tail ("adapters/filters/Foo.java"): a tail
 * that ends exactly one real file or folder resolves to its full path, and one
 * that ends several stays as written (it still names real files).
 */
function resolvePath(facts: PlanRepositoryFacts, raw: string): string | null {
  const clean = raw
    .trim()
    .replace(/^\.?\//, "")
    .replace(/\/$/, "");
  if (!clean || clean.includes("..")) return null;
  if (pathExists(facts, clean)) return clean;
  const matches = new Set<string>();
  for (const known of facts.paths) {
    const at = `/${known}/`.indexOf(`/${clean}/`);
    if (at >= 0) matches.add(known.slice(0, at + clean.length));
    if (matches.size > 1) return clean;
  }
  return [...matches][0] ?? null;
}

const PATH_DISPLAY_LIMIT = 60;

/** Long paths lose their leading folders, never the file name. */
function displayPath(path: string): string {
  if (path.length <= PATH_DISPLAY_LIMIT) return path;
  const parts = path.split("/");
  let tail = parts.pop()!;
  while (
    parts.length &&
    parts.at(-1)!.length + tail.length + 3 <= PATH_DISPLAY_LIMIT
  )
    tail = `${parts.pop()}/${tail}`;
  return tail.length + 2 <= PATH_DISPLAY_LIMIT
    ? `…/${tail}`
    : `…${tail.slice(-(PATH_DISPLAY_LIMIT - 1))}`;
}

function normalizeAction(
  raw: Json,
  known: string,
  narration: string,
  warnings: Warnings,
  where: string,
): ShotAction | null {
  const kind = text(raw.do) as (typeof DESIGNER_ACTIONS)[number];
  if (!DESIGNER_ACTIONS.includes(kind)) return null;
  const at = cueWord(raw.at, narration);
  if (at === null)
    warnings.push(`action cue "${text(raw.at)}" not in narration (${where})`);
  const targets = (Array.isArray(raw.target) ? raw.target : [raw.target])
    .map(normalizeShotId)
    .filter(Boolean);
  const action: ShotAction = {
    do: kind,
    at: at ?? "",
    target: targets,
  };
  if (Array.isArray(raw.lines)) action.lines = numbers(raw.lines, 99);
  if (Array.isArray(raw.rows)) action.rows = numbers(raw.rows, 99);
  if (kind === "replace" || kind === "type") {
    const field = kind === "type" ? "line" : "text";
    const original = text(raw[field]);
    const kept = withoutStrangeAddresses(original, known);
    if (kept !== original)
      warnings.push(`removed an unknown web address from ${kind} (${where})`);
    if (!kept.trim()) return null;
    action[field] = clip(kept, kind === "type" ? 72 : 60);
  }
  if (kind === "count") {
    action.value = numericValue(raw.value);
    if (action.value === null) {
      warnings.push(`dropped count without a value (${where})`);
      return null;
    }
  }
  return action;
}

/** Merge the designers' shots into the script, then check it against the repository. */
export function normalizeShots(
  script: Script,
  designed: Map<number, Json>,
  facts: PlanRepositoryFacts,
): { plan: ShotPlan; warnings: string[] } {
  const warnings = new Warnings();
  const beats: ShotBeat[] = [];
  let sceneIds = new Set<string>();
  let present = new Map<string, ShotElement>();
  let rowMaps = new Map<string, Map<number, number>>();
  // A designer who reuses an id in a scene means the newest element by it, so
  // later arrows and actions naming it land there (it is stored as `id_2`).
  let aliases = new Map<string, string>();
  // Scenes as runs of beats, each with the first layout its designer sent.
  const sceneOf: number[] = [];
  const sceneLayouts: unknown[] = [];
  script.beats.forEach((beat, index) => {
    const first = index === 0 || script.beats[index - 1]!.scene !== beat.scene;
    if (first) sceneLayouts.push(undefined);
    sceneOf.push(sceneLayouts.length - 1);
    sceneLayouts[sceneLayouts.length - 1] ??= designed.get(index)?.layout;
  });
  script.beats.forEach((beat, index) => {
    const where = `beat ${index}`;
    const first = index === 0 || script.beats[index - 1]!.scene !== beat.scene;
    if (first) {
      sceneIds = new Set();
      present = new Map();
      rowMaps = new Map();
      aliases = new Map();
    }
    const shot = designed.get(index);
    if (!shot) warnings.push(`no shot designed for ${where}`);
    const elements: ShotElement[] = [];
    const rawElements = list(shot?.elements);
    const rawActions = list(shot?.actions);
    if (rawElements.length > MAX_ELEMENTS_PER_BEAT)
      warnings.push(
        `dropped ${rawElements.length - MAX_ELEMENTS_PER_BEAT} elements past the limit (${where})`,
      );
    if (rawActions.length > MAX_ACTIONS_PER_BEAT)
      warnings.push(
        `dropped ${rawActions.length - MAX_ACTIONS_PER_BEAT} actions past the limit (${where})`,
      );
    for (const raw of rawElements.slice(0, MAX_ELEMENTS_PER_BEAT)) {
      const element = normalizeElement(
        raw,
        beat.narration,
        facts,
        warnings,
        where,
      );
      if (!element) continue;
      let id = element.id;
      for (let n = 2; sceneIds.has(id); n++) id = `${element.id}_${n}`;
      aliases.set(element.id, id);
      element.id = id;
      sceneIds.add(id);
      const rowMap = treeRowMaps.get(element);
      if (rowMap) rowMaps.set(id, rowMap);
      elements.push(element);
    }
    const resolve = (ref: unknown) => aliases.get(String(ref)) ?? String(ref);
    // Arrows join two elements (never another arrow) on screen by now; they
    // may be listed before the elements they join.
    const isEnd = (id: string) => {
      const end = present.get(id) ?? elements.find((e) => e.id === id);
      return Boolean(end) && end!.kind !== "arrow";
    };
    const kept = elements.filter((element) => {
      if (element.kind !== "arrow") return true;
      element.from = resolve(element.from);
      element.to = resolve(element.to);
      const ok =
        [element.from, element.to].every((end) => isEnd(String(end))) &&
        element.from !== element.to;
      if (!ok)
        warnings.push(
          `dropped arrow ${element.id} with a missing end (${where})`,
        );
      return ok;
    });
    for (const element of kept) present.set(element.id, element);
    const actions: ShotAction[] = [];
    for (const raw of rawActions.slice(0, MAX_ACTIONS_PER_BEAT)) {
      const action = normalizeAction(
        raw,
        facts.material ?? facts.sourceText,
        beat.narration,
        warnings,
        where,
      );
      if (!action) continue;
      const targets = (action.target as string[])
        .map(resolve)
        .filter((target) => present.has(target));
      if (action.do !== "reset" && !targets.length) {
        warnings.push(`dropped ${action.do} on a missing target (${where})`);
        continue;
      }
      action.target = targets;
      const rowMap = rowMaps.get(targets[0] ?? "");
      if (rowMap && Array.isArray(action.rows))
        action.rows = remapRows(action.rows as number[], rowMap);
      actions.push(action);
      if (action.do === "exit")
        for (const target of targets) present.delete(target);
    }
    beats.push({
      scene: beat.scene,
      narration: beat.narration,
      transition:
        first && SHOT_TRANSITIONS.includes(text(shot?.transition))
          ? text(shot?.transition)
          : "",
      elements: kept,
      actions,
    });
  });
  sceneLayouts.forEach((layout, scene) => {
    const group = beats.filter((_, index) => sceneOf[index] === scene);
    const opening = group[0]!;
    if (!opening.elements.some(subject)) {
      // An entirely missing scene already gets plain type on stage. For a
      // partial design, bring its first surviving subject in at the cut.
      const later = group.find((beat) => beat.elements.some(subject));
      if (later) {
        const [first] = later.elements.splice(
          later.elements.findIndex(subject),
          1,
        );
        opening.elements.push({ ...first!, at: "" });
        warnings.push(`advanced ${first!.id} to open scene ${scene}`);
      }
    }
    layOut(group, layout, facts, warnings);
    checkCode(group, facts.sourceText, warnings);
  });
  return {
    plan: { title: script.title, outro: script.outro, beats },
    warnings: warnings.done(),
  };
}

/**
 * Places one scene's elements from its layout (layout.ts). Elements sharing
 * a slot take turns: each leaves on the cue that brings the next one in.
 */
function layOut(
  beats: ShotBeat[],
  layout: unknown,
  facts: PlanRepositoryFacts,
  warnings: Warnings,
) {
  const parsed = parseLayout(layout);
  const solve = (all: ShotElement[]) =>
    solveLayout({
      layout: parsed,
      elements: all.filter((element) => element.kind !== "arrow"),
      arrows: all.filter((element) => element.kind === "arrow"),
      actions: beats.flatMap((beat) => beat.actions),
      pictures: facts.pictureSizes,
    });
  const { slots } = solve(beats.flatMap((beat) => beat.elements));
  const entry = (id: string) => {
    const beat = beats.findIndex((b) => b.elements.some((e) => e.id === id));
    const order =
      beat < 0 ? -1 : beats[beat]!.elements.findIndex((e) => e.id === id);
    return { beat, order };
  };
  for (const slot of slots) {
    const groups = slot
      .map((ids) => ({ ids, at: entry(ids[0]!) }))
      .filter((group) => group.at.beat >= 0)
      .sort((a, b) => a.at.beat - b.at.beat || a.at.order - b.at.order);
    for (let i = 1; i < groups.length; i++) {
      const next = groups[i]!;
      const beat = beats[next.at.beat]!;
      const exited = new Set(
        beats
          .slice(0, next.at.beat + 1)
          .flatMap((b) => b.actions)
          .filter((action) => action.do === "exit")
          .flatMap((action) => action.target),
      );
      const leaving = groups[i - 1]!.ids.filter((id) => !exited.has(id));
      if (!leaving.length) continue;
      const at = beat.elements[next.at.order]!.at;
      const later = groups.slice(i).flatMap((group) => group.ids);
      dropActionsOnDeparted(beats, next.at.beat, at, leaving, later, warnings);
      beat.actions.unshift({ do: "exit", at, target: leaving });
    }
  }
  // A beat that clears the screen starts afresh: what comes after it is laid
  // out on its own, with the whole frame to itself.
  const phases: ShotElement[][] = [];
  const live = new Set<string>();
  for (const beat of beats) {
    const gone = new Set(
      beat.actions.filter((a) => a.do === "exit").flatMap((a) => a.target),
    );
    const cleared = live.size > 0 && [...live].every((id) => gone.has(id));
    if (!phases.length || (cleared && beat.elements.length)) phases.push([]);
    for (const id of gone) live.delete(id);
    for (const element of beat.elements) {
      phases.at(-1)!.push(element);
      if (element.kind !== "arrow") live.add(element.id);
    }
    for (const action of beat.actions)
      if (action.do === "restore") for (const id of action.target) live.add(id);
  }
  if (phases.length > 1) for (const phase of phases) solve(phase);
}

/**
 * Drops what later words do to parts that have left their slot (and to the
 * arrows that left with them) while one of the parts that came after them
 * (`later`) stands there: the stage would draw them again, over it. Once the
 * slot is empty again, bringing one back is what the designer meant.
 */
function dropActionsOnDeparted(
  beats: ShotBeat[],
  exitBeat: number,
  exitAt: string,
  leaving: string[],
  later: string[],
  warnings: Warnings,
) {
  const departed = new Set(leaving);
  for (const beat of beats.slice(0, exitBeat + 1))
    for (const element of beat.elements)
      if (
        element.kind === "arrow" &&
        [element.from, element.to].some((end) => leaving.includes(String(end)))
      )
        departed.add(element.id);
  const spoken = beats.map((beat) => words(beat.narration));
  // Uncued, a part enters as its beat starts and an action comes halfway.
  const enters = (beat: number, at: string) =>
    at ? spoken[beat]!.indexOf(at) : 0;
  const acts = (beat: number, at: string) =>
    at ? spoken[beat]!.indexOf(at) : spoken[beat]!.length / 2;
  const left = enters(exitBeat, exitAt);
  const taken = (beat: number, word: number) =>
    later.some((id) => {
      const by = (b: number, w: number) =>
        b < beat || (b === beat && w <= word);
      const entered = beats.some((shot, b) =>
        shot.elements.some((e) => e.id === id && by(b, enters(b, e.at))),
      );
      const exited = beats.some((shot, b) =>
        shot.actions.some(
          (a) =>
            a.do === "exit" && a.target.includes(id) && by(b, acts(b, a.at)),
        ),
      );
      return entered && !exited;
    });
  for (let index = exitBeat; index < beats.length; index++) {
    const beat = beats[index]!;
    beat.actions = beat.actions.flatMap((action) => {
      const word = acts(index, action.at);
      if (
        action.do === "exit" ||
        (index === exitBeat && word < left) ||
        !taken(index, word)
      )
        return [action];
      const target = action.target.filter((id) => !departed.has(id));
      if (target.length === action.target.length) return [action];
      warnings.push(`dropped ${action.do} on a part that left its slot`);
      return target.length ? [{ ...action, target }] : [];
    });
  }
}
