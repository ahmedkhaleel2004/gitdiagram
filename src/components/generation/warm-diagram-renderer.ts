type NetworkInformation = { saveData?: boolean; effectiveType?: string };

/**
 * On a page that leads to diagrams (browse, home): once it has loaded and
 * the browser is idle, fetch the diagram viewer's code, so opening one
 * draws without first waiting on its ~700 KB (seconds on a slow phone).
 * Not with Data Saver on, nor on a connection the browser knows is slower
 * than 4G (metered data on a weak phone is most of our audience). Returns a
 * cancel. (Its own file, so those pages carry only this until they are
 * idle.)
 */
export function warmDiagramRenderer(): () => void {
  const connection = (navigator as { connection?: NetworkInformation })
    .connection;
  const effective = connection?.effectiveType;
  if (connection?.saveData || (effective && effective !== "4g"))
    return () => {};
  let cancelIdle = () => {};
  const start = () => {
    const warm = () =>
      void import("./load-diagram-renderer").then((module) =>
        module.loadDiagramRenderer(),
      );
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
