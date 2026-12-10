const BLOG_URL = "https://www.kuril.in/blog/";

// Keep the authored shortcode intact, including ref vs relref and fragments.
export function parseHugoReference(shortcode: string) {
  const match =
    /^\{\{< (?:ref|relref) "(?:blog\/)?([a-z0-9-]+)(?:\.md)?(#[\w-]+)?" >\}\}$/.exec(
      shortcode,
    );
  if (!match) return null;
  const [, slug, anchor = ""] = match;
  return { slug, anchor, shortcode, url: BLOG_URL + slug + "/" + anchor };
}

// Older imports stored just url and shortcode. A changed URL takes precedence.
export function getHugoReference(node: Record<string, unknown>) {
  const ref = node.hugoReference;
  if (
    !ref ||
    typeof ref !== "object" ||
    !("shortcode" in ref) ||
    typeof ref.shortcode !== "string"
  )
    return null;
  const parsed = parseHugoReference(ref.shortcode);
  return parsed && parsed.url === node.url ? parsed : null;
}
