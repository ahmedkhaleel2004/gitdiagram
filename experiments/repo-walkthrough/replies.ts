// Model replies kept on disk by their request, so that a rerun asks (and waits
// and pays) only for the stage that changed.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const isWhole = (text: string) =>
  !/"finish_reason":\s*"length"|"status":\s*"incomplete"/.test(text);

export async function keepReplies(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true });
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (
      !/^https:\/\/api\.(?:sarvam\.ai|openai\.com)\//.test(url) ||
      !init?.body
    )
      return real(input, init);
    const file = Bun.file(
      join(folder, `${Bun.hash(String(init.body)).toString(36)}.json`),
    );
    const headers = { "content-type": "application/json" };
    if (await file.exists()) {
      const known = await file.text();
      // One cut off is asked again, as it would be without this.
      if (isWhole(known)) return new Response(known, { headers });
    }
    const reply = await real(input, init);
    const text = await reply.text();
    if (reply.ok && isWhole(text)) await Bun.write(file, text);
    return new Response(text, { status: reply.status, headers });
  }) as typeof fetch;
}
