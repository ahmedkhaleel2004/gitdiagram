import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Faces = Record<string, string>;
const WEEK = 7 * 24 * 60 * 60_000;

// Only the first viewport's GitHub photos travel with the document. Each
// thumbnail displays at 32 CSS pixels; the original is available below it.
export class Avatars {
  faces: Faces = {};
  version = 0;
  /** When each photo was last asked for (ms). */
  private checked: Record<string, number> = {};
  private busy = false;
  private file: string;
  constructor(dir: string) {
    this.file = join(dir, "people-thumbnails.json");
    try {
      const snapshot = JSON.parse(readFileSync(this.file, "utf8"));
      this.faces = snapshot.faces;
      // One time for all of them (an older file) says nothing about each.
      if (typeof snapshot.checked === "object") this.checked = snapshot.checked;
    } catch {}
  }

  async refresh(urls: string[]) {
    if (this.busy) return;
    const due = (u: string) =>
      !this.faces[u] || Date.now() - (this.checked[u] ?? 0) >= WEEK;
    if (!urls.some(due)) return;
    this.busy = true;
    try {
      const old = this.faces;
      const next: Faces = {};
      const checked: Record<string, number> = {};
      const pending = [...urls];
      const read = async () => {
        for (let u = pending.pop(); u; u = pending.pop()) {
          const previous = old[u];
          if (previous) next[u] = previous;
          if (!due(u)) {
            checked[u] = this.checked[u]!;
            continue;
          }
          checked[u] = Date.now();
          const url = new URL(u);
          if (
            url.origin !== "https://avatars.githubusercontent.com" ||
            !/^\/u\/\d+$/.test(url.pathname)
          )
            continue;
          url.searchParams.set("s", "64");
          const r = await fetch(url, {
            redirect: "error",
            signal: AbortSignal.timeout(5000),
          }).catch(() => null);
          if (!r?.ok) continue;
          const format = new Map([
            ["image/jpeg", "jpeg"],
            ["image/png", "png"],
            ["image/webp", "webp"],
            ["image/gif", "gif"],
          ]).get(r.headers.get("content-type")?.split(";")[0] ?? "");
          if (!format || Number(r.headers.get("content-length")) > 131072) {
            await r.body?.cancel();
            continue;
          }
          const bytes = await r.arrayBuffer();
          if (bytes.byteLength > 131072) continue;
          const job = Bun.spawn(
            [
              "convert",
              "-limit",
              "thread",
              "1",
              format + ":-[0]",
              "-resize",
              "48x48",
              "-strip",
              "-quality",
              "62",
              "webp:-",
            ],
            { stdin: new Blob([bytes]), stdout: "pipe", stderr: "ignore" },
          );
          const [out, code] = await Promise.all([
            new Response(job.stdout).arrayBuffer(),
            job.exited,
          ]);
          if (!code && out.byteLength && out.byteLength < 8192)
            next[u] =
              "data:image/webp;base64," + Buffer.from(out).toString("base64");
        }
      };
      await Promise.all([read(), read()]);
      this.faces = next;
      this.checked = checked;
      this.version++;
      writeFileSync(
        this.file + ".tmp",
        JSON.stringify({ faces: next, checked }),
        { mode: 0o600 },
      );
      renameSync(this.file + ".tmp", this.file);
    } catch (error) {
      console.error("Could not refresh dashboard thumbnails", error);
    } finally {
      this.busy = false;
    }
  }
}
