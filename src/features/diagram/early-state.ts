import { serializeJsonLd } from "~/components/json-ld";

// A repository page without a stored diagram first asks whether the visitor
// has one of their own (a private repository) or one was made since the page
// was cached, and only then starts a new one. Asked by a script in the page,
// the answer travels while the page's code loads instead of after it.

interface EarlyState {
  repository: string;
  answer: Promise<Response>;
}

declare global {
  interface Window {
    __diagramState?: EarlyState;
  }
}

/** The request, the same whoever sends it. */
export function diagramStateRequest(username: string, repo: string) {
  return {
    url: "/api/diagram-state",
    init: {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ username, repo }),
    } satisfies RequestInit,
  };
}

/**
 * The script. It leaves the question to the page's code while a credential of
 * an old version still waits in the browser: that one is moved to the server
 * first (credentials/api.ts), or a private diagram would not be found.
 */
export function earlyStateScript(username: string, repo: string): string {
  const { url, init } = diagramStateRequest(username, repo);
  const text = (value: unknown) => serializeJsonLd(value);
  return `(function(){try{if(localStorage.getItem("openai_api_key")!==null||localStorage.getItem("github_pat")!==null)return}catch(e){return}var a=fetch(${text(url)},${text(init)});a.catch(function(){});window.__diagramState={repository:${text(`${username}/${repo}`)},answer:a}})()`;
}

/** The script's answer, once: whoever asks again wants a fresh one. */
export function takeEarlyState(
  username: string,
  repo: string,
): Promise<Response> | null {
  const early = window.__diagramState;
  delete window.__diagramState;
  return early?.repository === `${username}/${repo}` ? early.answer : null;
}
