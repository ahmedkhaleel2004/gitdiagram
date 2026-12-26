import { evaluate } from "./scripts";
import type { Store } from "./store";

export type Command = [string, ...(string | number)[]];
export type Batch = { pipeline: boolean; commands: Command[] };

function command(input: unknown): Command {
  if (
    !Array.isArray(input) ||
    typeof input[0] !== "string" ||
    !input.every(
      (value) => typeof value === "string" || typeof value === "number",
    )
  )
    throw new Error("Invalid state command");
  return input as Command;
}

export function parse(body: unknown, pipeline: boolean): Batch {
  if (!pipeline) return { pipeline, commands: [command(body)] };
  if (!Array.isArray(body) || body.length > 1000)
    throw new Error("Invalid pipeline");
  return { pipeline, commands: body.map(command) };
}

export function invoke(store: Store, [name, ...args]: Command): unknown {
  if (name.toUpperCase() !== "EVAL") return store.call(name, ...args);
  const [script, count, ...values] = args.map(String);
  const n = Number(count);
  if (!script || !Number.isSafeInteger(n) || n < 0 || n > values.length)
    throw new Error("Invalid script parameters");
  return evaluate(
    store.call.bind(store),
    script,
    values.slice(0, n),
    values.slice(n),
  );
}

// Each script is indivisible. A pipeline keeps its original ordered replies,
// including successful commands on either side of a failed command.
export function execute(
  batch: Batch,
  store: Store,
  storage: Pick<DurableObjectStorage, "transactionSync">,
) {
  const results = batch.commands.map((cmd) => {
    try {
      const result = storage.transactionSync(() => invoke(store, cmd));
      return { result };
    } catch (error) {
      // Never log or return operands. They can contain sign-in or payment data.
      const reason = error instanceof Error ? error.message : "";
      console.error(
        JSON.stringify({
          event: "state.command_failed",
          command: /^[A-Z]+$/.test(cmd[0]) ? cmd[0] : "unknown",
          reason: reason.startsWith("WRONGTYPE")
            ? "type"
            : /script/i.test(reason)
              ? "script"
              : "transaction",
        }),
      );
      return { error: "State command failed" };
    }
  });
  return batch.pipeline ? results : results[0]!;
}
