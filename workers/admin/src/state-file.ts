import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Saves a state file whole: a stop part-way leaves the last good one. Only
 * this user can read it, as some hold people's emails.
 */
export function saveStateFile(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/**
 * Saves a state file that only gives the next restart a head start: a failed
 * write is logged as `event`, or not at all without one.
 */
export function tryStateFile(file: string, text: string, event?: string) {
  try {
    saveStateFile(file, text);
  } catch (error) {
    if (event) console.error(JSON.stringify({ event, error: String(error) }));
  }
}
