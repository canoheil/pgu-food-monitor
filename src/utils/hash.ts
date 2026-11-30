/**
 * Deterministic, dependency-free 32-bit FNV-1a hash.
 *
 * Used for stable content hashes and event keys so that identical data always
 * produces the same digest across retries and Worker restarts. This is not a
 * cryptographic hash — it only needs to be stable and fast.
 */
export function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  // Convert to unsigned 32-bit and render as zero-padded hex.
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Combine several strings into one stable hash input. */
export function combineHash(...parts: Array<string | number>): string {
  return fnv1aHash(parts.join("|"));
}
