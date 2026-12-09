/**
 * The example repositories the home page offers, in the order shown, and
 * the group of each diagram worth showing first when the slab can't hold it
 * all (the home page's framing favours it).
 */
export const HOME_EXAMPLES = [
  { name: "FastAPI", path: "/fastapi/fastapi", focus: "group_runtime" },
  { name: "Flask", path: "/pallets/flask", focus: "group_request" },
  {
    name: "Monkeytype",
    path: "/monkeytypegame/monkeytype",
    focus: "group_frontend",
  },
  {
    name: "GitDiagram",
    path: "/ahmedkhaleel2004/gitdiagram",
    focus: "group_diagram_pipeline",
  },
] as const;

export type HomeExamplePath = (typeof HOME_EXAMPLES)[number]["path"];
