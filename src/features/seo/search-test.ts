// A repository keeps its group through changes in spelling, rank and traffic.
export function searchTestArm(repository: string, testId: string): 0 | 1 {
  let hash = 0x811c9dc5;
  for (const char of `${testId}:${repository}`.toLowerCase()) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  // Preserve the live title test. FNV's low bit only ever repeats or
  // reverses the same split when the prefix changes. Mix before splitting
  // for every subsequent experiment (MurmurHash3 finalizer).
  if (testId !== "t1-what-is") {
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 0x85ebca6b);
    hash ^= hash >>> 13;
    hash = Math.imul(hash, 0xc2b2ae35);
    hash ^= hash >>> 16;
  }
  return (hash & 1) as 0 | 1;
}

export const IMAGE_TEST_ID = "i1-diagram-png";
