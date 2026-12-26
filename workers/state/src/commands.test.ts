import { expect, test, spyOn } from "bun:test";
import { execute, parse } from "./commands";
import { fixture } from "./scripts-fixture";

test("reject invalid batches before the first write", () => {
  expect(() =>
    parse(
      [
        ["SET", "a", "1"],
        ["HSET", "b", {}],
      ],
      true,
    ),
  ).toThrow();
  expect(() => parse([], false)).toThrow();
  expect(() =>
    parse(
      Array.from({ length: 1001 }, () => ["GET", "x"]),
      true,
    ),
  ).toThrow();
});

test("pipeline isolates errors, rolls back a failed command and preserves order", () => {
  const { db, store } = fixture();
  const storage = { transactionSync: <T>(fn: () => T) => db.transaction(fn)() };
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    const batch = parse(
      [
        ["SET", "x", "first"],
        ["HSET", "secret", "invalid"],
        ["GET", "x"],
        ["TYPE", "secret"],
      ],
      true,
    );
    expect(execute(batch, store, storage)).toEqual([
      { result: "OK" },
      { error: "State command failed" },
      { result: "first" },
      { result: "none" },
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
  } finally {
    log.mockRestore();
  }
});
