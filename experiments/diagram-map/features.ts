// What each source file of the test repositories looks like (who uses it, its
// size, its place), beside whether it is a core module: the data ranking.py learns from.
// bun --conditions=react-server experiments/diagram-map/features.ts <expected.json> <out.json>
import { loadRepository } from "../diagram-savant/repos";
import { rankSourcePaths } from "~/server/generate/repository-context";
const [expectedPath = "", out = ""] = process.argv.slice(2);
const expected: Record<string, string[]> = await Bun.file(expectedPath).json();
const rows: object[] = [];
await Promise.all(
  Object.entries(expected)
    .filter(([, m]) => m.length > 1)
    .map(async ([slug, modules]) => {
      const { texts, references, pathTypes } = await loadRepository(slug);
      const blobs = new Map(
        [...texts].map(([p, t]) => [p, { sha: "", size: t.length }]),
      );
      const byName = new Map(
        rankSourcePaths({ pathTypes, sourceBlobs: blobs } as never, 300).map(
          (p, i) => [p, i],
        ),
      );
      const usedBy = new Map<string, string[]>();
      for (const [file, list] of references)
        for (const target of list)
          if (target !== file)
            (usedBy.get(target) ?? usedBy.set(target, []).get(target)!).push(
              file,
            );
      for (const [path, text] of texts) {
        const users = usedBy.get(path) ?? [];
        const folder = path.slice(0, path.lastIndexOf("/") + 1);
        rows.push({
          slug,
          path,
          core: modules.includes(path),
          inCoreFolder: modules.some((m) => path.startsWith(`${m}/`)),
          size: text.length,
          users: users.length,
          userFolders: new Set(
            users.map((u) => u.slice(0, u.lastIndexOf("/") + 1)),
          ).size,
          usersOutside: users.filter((u) => !u.startsWith(folder) || !folder)
            .length,
          uses: references.get(path)!.length,
          depth: path.split("/").length,
          nameRank: byName.get(path) ?? 300,
          files: texts.size,
          userList: users,
        });
      }
    }),
);
await Bun.write(out, JSON.stringify(rows));
console.log(rows.length);
