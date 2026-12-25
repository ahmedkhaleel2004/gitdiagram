import { safeDecode } from "./safe-decode";

const exampleRepoPaths = new Set([
  "/fastapi/fastapi",
  "/ahmedkhaleel2004/gitdiagram",
  "/pallets/flask",
  "/monkeytypegame/monkeytype",
]);

export function isExampleRepo(username: string, repo: string) {
  return exampleRepoPaths.has(
    `/${safeDecode(username)}/${safeDecode(repo)}`.toLowerCase(),
  );
}
