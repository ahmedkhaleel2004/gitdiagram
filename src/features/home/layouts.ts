import type { CarvedLayout } from "~/features/diagram/carved-layout";

import fastapi from "./layouts/fastapi.json";
import flask from "./layouts/flask.json";
import gitdiagram from "./layouts/gitdiagram.json";
import monkeytype from "./layouts/monkeytype.json";
import type { HomeExamplePath } from "./examples";

/*
 * The real diagrams of the four examples, carved on the home page: each
 * JSON file is the layout gitdiagram.com stores for that diagram (the one
 * its repository page draws, src/server/diagram-layout/). When a diagram
 * is regenerated or the layout version changes, refresh them with
 * `bun run home:layouts` (`--check` says which are stale).
 */
export const HOME_LAYOUTS: Record<HomeExamplePath, CarvedLayout> = {
  "/fastapi/fastapi": fastapi as CarvedLayout,
  "/pallets/flask": flask as CarvedLayout,
  "/monkeytypegame/monkeytype": monkeytype as CarvedLayout,
  "/ahmedkhaleel2004/gitdiagram": gitdiagram as CarvedLayout,
};
