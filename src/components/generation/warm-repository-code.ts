import { REPOSITORY_CODE_PATH } from "~/lib/placeholder-repo";

type NetworkInformation = { saveData?: boolean; effectiveType?: string };

/**
 * On browse: once it has loaded and the browser is idle, fetch the
 * repository page's own code, so the first diagram opened waits only for
 * its data. The example address is that same page with no repository in it:
 * a small answer, the same for everyone, that names exactly the files the
 * page needs. (An `import()` of the page's code from here is packed apart:
 * it brings other files, and the page still fetches its own.) The layout
 * engine and its worker are needed only for a missing layout or a new
 * diagram, so they are left out. Skip slow connections and Data Saver.
 */
export function warmRepositoryCode(
  prefetchPage: (href: string) => void,
): () => void {
  const connection = (navigator as { connection?: NetworkInformation })
    .connection;
  const effective = connection?.effectiveType;
  if (connection?.saveData || (effective && effective !== "4g"))
    return () => {};
  let cancelIdle = () => {};
  const start = () => {
    const warm = () => prefetchPage(REPOSITORY_CODE_PATH);
    if (typeof window.requestIdleCallback === "function") {
      const handle = window.requestIdleCallback(warm, { timeout: 3000 });
      cancelIdle = () => window.cancelIdleCallback(handle);
    } else {
      const handle = window.setTimeout(warm, 1000);
      cancelIdle = () => window.clearTimeout(handle);
    }
  };
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
  return () => {
    window.removeEventListener("load", start);
    cancelIdle();
  };
}
