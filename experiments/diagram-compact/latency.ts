// How long reading a repository takes when GitHub answers as it does for the
// live site (from its logs: about 0.23 s a file, and one request in a thousand
// never answers), with whichever version of the code this checkout holds.
// bun --conditions=react-server experiments/diagram-compact/latency.ts [rounds] [hanging per thousand]
import { createHash } from "node:crypto";
import { prepareRepositoryContext } from "~/server/generate/repository-context";
import { fetchSourceContext } from "~/server/generate/source-context";
import { loadRepository } from "../diagram-savant/repos";

const [rounds = "3", hanging = "1"] = process.argv.slice(2);
const slugs = [
  "encode/httpx",
  "pallets/flask",
  "gin-gonic/gin",
  "trpc/trpc",
  "BurntSushi/ripgrep",
  "sidekiq/sidekiq",
  "caddyserver/caddy",
  "Alamofire/Alamofire",
  "fatedier/frp",
  "tokio-rs/axum",
  "psf/requests",
  "dotnet/eShop",
];
// The same luck for every version: seeded.
let seed = 7;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const jobs = await Promise.all(
  slugs.map(async (slug) => {
    const { pathTypes, texts } = await loadRepository(slug);
    const sourceBlobs = new Map(
      [...texts].map(([path, text]) => {
        const bytes = Buffer.from(text);
        return [
          path,
          {
            sha: createHash("sha1")
              .update(`blob ${bytes.length}\0`)
              .update(bytes)
              .digest("hex"),
            size: bytes.length,
          },
        ];
      }),
    );
    return {
      slug,
      texts,
      githubData: {
        defaultBranch: "HEAD",
        isPrivate: false,
        readme: "",
        stargazerCount: null,
        pathTypes,
        sourceBlobs,
        fileTree: [...pathTypes.keys()].join("\n"),
      },
    };
  }),
);
globalThis.fetch = ((input: string, { signal }: RequestInit) => {
  const [, owner, repo, , ...rest] = new URL(input).pathname
    .split("/")
    .map(decodeURIComponent);
  const text = jobs
    .find((job) => job.slug === `${owner}/${repo}`)!
    .texts.get(rest.join("/"));
  const ms =
    random() * 1000 < Number(hanging)
      ? 1e9
      : 230 *
        Math.exp(
          0.45 *
            Math.sqrt(-2 * Math.log(random())) *
            Math.cos(2 * Math.PI * random()),
        );
  return new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        resolve(
          new Response(text ?? "", { status: text === undefined ? 404 : 200 }),
        ),
      Math.min(ms, 2e9),
    );
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}) as unknown as typeof fetch;
const times: number[] = [];
let files = 0;
for (let round = 0; round < Number(rounds); round++)
  await Promise.all(
    jobs.map(async ({ slug, githubData }) => {
      const [username, repo] = slug.split("/") as [string, string];
      const started = performance.now();
      const sources = await fetchSourceContext({
        username,
        repo,
        githubData,
        ...prepareRepositoryContext(githubData as never),
      } as never);
      times.push(performance.now() - started);
      files += sources.readPaths!.length;
    }),
  );
times.sort((a, b) => a - b);
console.log(
  `${times.length} repositories, ${(files / times.length).toFixed(0)} files each: median ${times[times.length >> 1]!.toFixed(0)} p90 ${times[Math.floor(times.length * 0.9)]!.toFixed(0)} max ${times.at(-1)!.toFixed(0)} ms`,
);
process.exit(0);
