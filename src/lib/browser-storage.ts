// What a browser remembers for a page that works the same without it. Storage
// can be blocked (private modes, strict cookie settings, embedded browsers).

export function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Not remembered; this visit still uses the value.
  }
}
