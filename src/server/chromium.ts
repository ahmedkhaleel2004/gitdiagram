import "server-only";

import { join } from "node:path";
import type { Browser } from "puppeteer-core";

/** Launch the host's Chromium with its profile in `dir`, which the caller removes. */
export async function launchChromium(
  dir: string,
  headless: true | "shell",
): Promise<Browser> {
  const puppeteer = (await import("puppeteer-core")).default;
  const executablePath = process.env.VIDEO_RENDER_CHROME_PATH?.trim();
  if (!executablePath)
    throw new Error(
      "Set VIDEO_RENDER_CHROME_PATH to a headless Chromium to render or lay out locally.",
    );
  // Extra Chromium flags for this host, such as a container's --no-sandbox.
  const args =
    process.env.VIDEO_RENDER_CHROME_ARGS?.split(/\s+/).filter(Boolean);
  return puppeteer.launch({
    executablePath,
    headless,
    userDataDir: join(dir, "profile"),
    // Puppeteer would close Chromium on the server's stop signal; a container
    // finishes its work first (drain.ts), and every caller closes its own.
    handleSIGTERM: false,
    handleSIGINT: false,
    handleSIGHUP: false,
    ...(args?.length ? { args } : {}),
  });
}
