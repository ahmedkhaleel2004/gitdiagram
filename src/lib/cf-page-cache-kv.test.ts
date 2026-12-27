// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  PRODUCTION_CONFIGS,
  kvProblems,
  withPageCacheKvId,
} from "../../scripts/cf-page-cache-kv.mjs";

const REAL_ID = "0123456789abcdef0123456789abcdef";
const read = (file: string) =>
  readFileSync(join(__dirname, "../..", file), "utf8");

describe("the page cache's KV namespace id", () => {
  it("is set in every production config by one command", () => {
    for (const file of PRODUCTION_CONFIGS) {
      const updated = withPageCacheKvId(read(file), REAL_ID);
      expect(updated, file).not.toBeNull();
      expect(kvProblems(updated!, file), file).toEqual([]);
    }
  });

  it("stops a deploy while any config still holds a placeholder", () => {
    const text = `{
      // a comment with "quotes"
      "kv_namespaces": [
        { "binding": "PAGE_CACHE_KV", "id": "REPLACE_WITH_PAGE_CACHE_KV_ID" },
      ],
    }`;
    expect(kvProblems(text, "wrangler.jsonc")).toEqual([
      'wrangler.jsonc: PAGE_CACHE_KV has id "REPLACE_WITH_PAGE_CACHE_KV_ID", not a real namespace id',
    ]);
    expect(
      kvProblems(
        text.replace("REPLACE_WITH_PAGE_CACHE_KV_ID", REAL_ID),
        "wrangler.jsonc",
      ),
    ).toEqual([]);
  });

  it("passes a config without KV bindings (staging without its own namespace)", () => {
    expect(kvProblems(`{ "name": "x" }`, "wrangler.staging.jsonc")).toEqual([]);
  });

  it("refuses an unreadable config rather than letting it through", () => {
    expect(kvProblems("{ nope", "broken.jsonc")).toHaveLength(1);
  });
});
