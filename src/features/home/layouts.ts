import type { CarvedLayout } from "~/features/diagram/carved-layout";

import fastapi from "./layouts/fastapi.json";
import flask from "./layouts/flask.json";
import gitdiagram from "./layouts/gitdiagram.json";
import monkeytype from "./layouts/monkeytype.json";
import type { HomeExamplePath } from "./examples";

/*
 * The real diagrams of the four examples, carved on the home page. Each
 * JSON file is extractLayout() (src/features/diagram/extract-layout.ts) run
 * in Chromium over the stored production diagram (its light-theme Mermaid
 * render plus its Mermaid source, as last generated on gitdiagram.com),
 * with coordinates cut to one decimal. To refresh one, render the stored
 * diagram and run extractLayout on it again.
 */
export const HOME_LAYOUTS: Record<HomeExamplePath, CarvedLayout> = {
  "/fastapi/fastapi": fastapi as CarvedLayout,
  "/pallets/flask": flask as CarvedLayout,
  "/monkeytypegame/monkeytype": monkeytype as CarvedLayout,
  "/ahmedkhaleel2004/gitdiagram": gitdiagram as CarvedLayout,
};
