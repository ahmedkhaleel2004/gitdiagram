/** The messages of the complete events in `buffer`, and what is left of it. */
function parseEvents<T>(buffer: string): { messages: T[]; remainder: string } {
  const events = buffer.replace(/\r\n/g, "\n").split("\n\n");
  const remainder = events.pop() ?? "";
  const messages: T[] = [];
  for (const line of events.flatMap((event) => event.split("\n"))) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload) continue;
    try {
      messages.push(JSON.parse(payload) as T);
    } catch {
      // Ignore malformed chunks.
    }
  }
  return { messages, remainder };
}

/**
 * Read a server-sent event body to its end and hand over each message:
 * decodes across chunk boundaries, flushes the decoder for a final event sent
 * without a blank line, and always lets go of the body. Returning `false` from
 * `onMessage` stops reading and cancels the rest of the stream; so does a
 * throw, which is passed on to the caller.
 *
 * Resolves `"stopped"` when the handler stopped early, else `"ended"`.
 */
export async function readSSEStream<T>(
  body: ReadableStream<Uint8Array>,
  onMessage: (message: T) => boolean | void | Promise<boolean | void>,
  onActivity?: () => void,
): Promise<"ended" | "stopped"> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deliver = async (messages: T[]) => {
    for (const message of messages) {
      if ((await onMessage(message)) === false) return false;
    }
    return true;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > 0) onActivity?.();
      buffer += decoder.decode(value, { stream: true });
      const { messages, remainder } = parseEvents<T>(buffer);
      buffer = remainder;
      if (!(await deliver(messages))) {
        await reader.cancel().catch(() => undefined);
        return "stopped";
      }
    }
    buffer += decoder.decode();
    const { messages } = parseEvents<T>(`${buffer}\n\n`);
    return (await deliver(messages)) ? "ended" : "stopped";
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}
