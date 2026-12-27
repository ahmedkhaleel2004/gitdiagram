/** How a generate run ended, from its whole event stream. */
export function lastMessage(stream: string): { usd: number; error?: string } {
  let usd = 0;
  let error: string | undefined = "the stream ended without a result";
  for (const line of stream.split("\n")) {
    if (!line.startsWith("data:")) continue;
    let message: {
      status?: string;
      error?: string;
      error_code?: string;
      cost_summary?: { amountUsd?: number };
    };
    try {
      message = JSON.parse(line.slice(5)) as typeof message;
    } catch {
      continue;
    }
    usd = message.cost_summary?.amountUsd ?? usd;
    if (message.status === "complete" && !message.error) error = undefined;
    else if (message.status === "error" || message.error)
      error = `${message.error_code ?? "error"}: ${message.error ?? ""}`;
  }
  return error ? { usd, error } : { usd };
}
