// Kept apart from the graph schema (zod), so code that reaches the browser can
// tidy diagram text without bundling the schema.
export function normalizeDiagramText(value: string): string {
  return value
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}
