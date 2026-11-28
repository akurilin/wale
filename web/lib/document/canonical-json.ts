/**
 * Recursively sorts object keys so equal trees serialize identically.
 * Postgres `jsonb` does not keep key order, so a document saved as
 * `{ "type": "heading", "attrs": {...} }` can come back as
 * `{ "attrs": {...}, "type": "heading" }`. Anything that compares or hashes
 * documents as strings must go through this first, or a document that was just
 * saved looks changed when it is read back.
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, canonicalize(record[key])]),
    );
  }
  return value;
}

/** Serializes a JSON value with sorted keys, for comparisons and hashing. */
export function canonicalJsonString(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}
