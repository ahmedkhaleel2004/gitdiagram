// The DOM matchers, only for test files that have a DOM (a file marked
// `@vitest-environment node` has none).
if (typeof document !== "undefined")
  await import("@testing-library/jest-dom/vitest");
