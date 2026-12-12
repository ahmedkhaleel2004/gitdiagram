type NetworkInformation = { saveData?: boolean; effectiveType?: string };

/**
 * On a page that leads to diagrams (browse, home): once it has loaded and
 * the browser is idle, warm just the viewer. Public diagrams usually come
 * with a drawing. The layout engine and its worker are needed only for a
 * missing layout or a new diagram. Skip slow connections and Data Saver.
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
      void import("~/components/mermaid-diagram").catch((error: unknown) => {
        console.warn("[gitdiagram] Could not warm the diagram viewer:", error);
      });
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
