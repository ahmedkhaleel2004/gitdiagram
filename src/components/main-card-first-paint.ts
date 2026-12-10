import type { RecentDiagram } from "~/features/recent/recent-diagrams";

/**
 * The repository form's first paint, as the browser will keep it.
 *
 * Two things in the form are known only to the browser: which placeholder
 * fits the field (a media query), and the visitor's recent diagrams
 * (localStorage). Left to React they change after hydration, and the
 * recent row pushes the words and the sponsor around (a layout shift on
 * every visit once a visitor has opened two diagrams). So an inline script,
 * right after the examples in the server's HTML, sets the placeholder and
 * draws the recent row before the first paint, and leaves what it drew on
 * `window`: the form hydrates from exactly that (main-card.tsx), so the
 * DOM and React agree and nothing moves.
 *
 * `drawFirstPaint` runs as that script, so it must be self-contained: it is
 * serialized with `toString()` into the page. What it draws must be the
 * recent row main-card.tsx renders, element for element and attribute for
 * attribute (main-card-first-paint.test.tsx hydrates one over the other).
 */

/** What the script drew, for the form's hydration to start from. */
interface FirstPaint {
  placeholder: string | null;
  recent: readonly RecentDiagram[] | null;
}

interface FirstPaintConfig {
  global: string;
  storageKey: string;
  ownerPattern: string;
  repoPattern: string;
  placeholders: readonly (readonly [query: string, text: string])[];
  widePlaceholder: string;
  /** Class names, as main-card.tsx gives them. */
  classes: {
    row: string;
    rowLabel: string;
    chips: string;
    chip: string;
    chipName: string;
    chipOwner: string;
    chipArrow: string;
    clear: string;
  };
  clearLabel: string;
  /** The clear key's icon, as lucide's X renders it. */
  clearIcon: string;
}

export const FIRST_PAINT_GLOBAL = "__gitdiagramFormFirstPaint";

function drawFirstPaint(script: HTMLScriptElement | null, c: FirstPaintConfig) {
  const drawn: FirstPaint = { placeholder: null, recent: null };
  (window as unknown as Record<string, FirstPaint>)[c.global] = drawn;
  const card = script && script.parentElement;
  if (!script || !card) return;

  try {
    const input = card.querySelector("input");
    let text = c.widePlaceholder;
    if (typeof window.matchMedia === "function")
      for (const [query, narrow] of c.placeholders)
        if (window.matchMedia(query).matches) {
          text = narrow;
          break;
        }
    if (input) {
      input.setAttribute("placeholder", text);
      drawn.placeholder = text;
    }
  } catch {
    // The server's placeholder stays, and the form hydrates from it.
  }

  try {
    const raw = window.localStorage.getItem(c.storageKey);
    const list: unknown = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(list)) return;
    const owner = new RegExp(c.ownerPattern);
    const repo = new RegExp(c.repoPattern);
    const seen: Record<string, true> = Object.create(null) as Record<
      string,
      true
    >;
    const picked: RecentDiagram[] = [];
    // The same rules as recent-diagrams.ts's parse, for its first two.
    for (const value of list as unknown[]) {
      if (picked.length === 2) break;
      if (!value || typeof value !== "object") continue;
      const entry = value as Record<string, unknown>;
      if (
        typeof entry.owner !== "string" ||
        !owner.test(entry.owner) ||
        typeof entry.repo !== "string" ||
        !repo.test(entry.repo) ||
        entry.repo === "." ||
        entry.repo === ".." ||
        !(
          entry.lastSuccessfulAt === null ||
          (typeof entry.lastSuccessfulAt === "string" &&
            entry.lastSuccessfulAt.length <= 64)
        ) ||
        typeof entry.viewedAt !== "number" ||
        !Number.isFinite(entry.viewedAt)
      )
        continue;
      const key = entry.owner + "/" + entry.repo;
      if (seen[key]) continue;
      seen[key] = true;
      picked.push({
        owner: entry.owner,
        repo: entry.repo,
        lastSuccessfulAt: entry.lastSuccessfulAt,
        viewedAt: entry.viewedAt,
      });
    }
    // One entry is usually the page just left: the row earns its place
    // from two (main-card.tsx).
    if (picked.length < 2) return;
    const arrow = card.getElementsByClassName(c.classes.chipArrow)[0];
    if (!arrow) return;

    // Attributes in the order React sets them, class last.
    const make = (
      tag: string,
      className: string,
      attributes: readonly (readonly [string, string])[] = [],
    ) => {
      const element = document.createElement(tag);
      for (const [name, value] of attributes) element.setAttribute(name, value);
      element.className = className;
      return element;
    };
    const row = make("div", c.classes.row);
    const label = make("span", c.classes.rowLabel);
    label.textContent = "Recent";
    const chips = make("div", c.classes.chips);
    for (const entry of picked) {
      const name = entry.owner + "/" + entry.repo;
      const chip = make("a", c.classes.chip, [
        ["href", "/" + name],
        ["title", name],
        ["aria-label", name],
      ]);
      const chipName = make("span", c.classes.chipName);
      const chipOwner = make("span", c.classes.chipOwner);
      // Two text nodes, as React renders `{owner}/` (one would shape the
      // name a hair differently).
      chipOwner.appendChild(document.createTextNode(entry.owner));
      chipOwner.appendChild(document.createTextNode("/"));
      chipName.appendChild(chipOwner);
      chipName.appendChild(document.createTextNode(entry.repo));
      chip.appendChild(chipName);
      chip.appendChild(arrow.cloneNode(true));
      chips.appendChild(chip);
    }
    const clear = make("button", c.classes.clear, [
      ["type", "button"],
      ["title", c.clearLabel],
      ["aria-label", c.clearLabel],
    ]);
    clear.innerHTML = c.clearIcon;
    row.appendChild(label);
    row.appendChild(chips);
    row.appendChild(clear);

    card.insertBefore(row, script);
    drawn.recent = picked;
    card.setAttribute("data-recent", "true");
  } catch {
    // Without storage (or with a broken entry) there is no row, as on the
    // server.
  }
}

export function firstPaintScript(config: FirstPaintConfig) {
  return `(${drawFirstPaint.toString()})(document.currentScript,${JSON.stringify(config)});`;
}

/** What the script drew, while the form hydrates; null on the server and
 *  where it did not run. */
export function firstPaint(): FirstPaint | null {
  if (typeof window === "undefined") return null;
  return (
    (window as unknown as Record<string, FirstPaint | undefined>)[
      FIRST_PAINT_GLOBAL
    ] ?? null
  );
}
