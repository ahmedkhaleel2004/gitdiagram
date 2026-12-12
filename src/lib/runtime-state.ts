// The same named object owns every key used together in one transaction.
// Keep the name in sync with workers/state/src/index.ts. Node, staging and
// local scripts use the authenticated HTTP endpoint instead.
export interface StateNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

export function stateRequest(
  namespace: StateNamespace | undefined,
  url: string,
  init: RequestInit,
): Promise<Response> {
  if (!namespace) return fetch(url, init);
  const path = new URL(url).pathname.endsWith("/pipeline") ? "/pipeline" : "/";
  const request = new Request("https://state.internal" + path, {
    method: "POST",
    body: init.body,
    signal: init.signal,
  });
  return namespace.get(namespace.idFromName("gitdiagram")).fetch(request);
}
