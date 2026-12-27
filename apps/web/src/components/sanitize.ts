import DOMPurify from "dompurify";

/**
 * Job descriptions are sanitised at ingestion and again here, under a CSP that forbids inline
 * styles and scripts (docs/frontend-and-api.md#principles).
 */
const purifier = DOMPurify();
purifier.setConfig({
  USE_PROFILES: { html: true },
  FORBID_TAGS: ["style", "form", "input", "button", "iframe", "object", "embed", "svg", "math"],
  FORBID_ATTR: ["style", "class", "id", "target"],
});
purifier.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer nofollow");
  }
});

export function sanitizeHtml(html: string): string {
  return purifier.sanitize(html);
}
