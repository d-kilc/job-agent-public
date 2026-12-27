/**
 * HTML handling shared by every discovery client: entity unescaping (Greenhouse double-escapes its
 * content), allow-list sanitising for display, and conversion to plain text for filters and prompts.
 * ATS HTML is third-party data; nothing here executes or trusts it.
 */
import { decodeHTML } from "entities";
import { parseDocument } from "htmlparser2";
import sanitize from "sanitize-html";

/** Decodes HTML entities once: "&lt;p&gt;Tom &amp;amp; Jerry&lt;/p&gt;" → "<p>Tom &amp; Jerry</p>". */
export function unescapeHtml(text: string): string {
  return decodeHTML(text);
}

const ALLOWED_TAGS = [
  "p",
  "br",
  "hr",
  "div",
  "span",
  "ul",
  "ol",
  "li",
  "strong",
  "em",
  "b",
  "i",
  "u",
  "s",
  "sub",
  "sup",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "a",
  "blockquote",
  "code",
  "pre",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
];

/** Keeps structural and inline formatting tags and `href`s; drops everything else (scripts, styles, images, attributes). */
export function sanitizeHtml(html: string): string {
  return sanitize(html, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: { a: ["href"] },
    allowedSchemes: ["http", "https", "mailto"],
    allowProtocolRelative: false,
    disallowedTagsMode: "discard",
    nonTextTags: ["script", "style", "textarea", "option", "noscript", "head", "title"],
  });
}

/** Blocks that end with a blank line (paragraph breaks). */
const PARAGRAPH_TAGS = new Set([
  "p",
  "div",
  "section",
  "article",
  "header",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "table",
  "blockquote",
  "pre",
  "hr",
]);
/** Blocks that end with a single newline (lines within a structure). */
const LINE_TAGS = new Set(["li", "tr", "dt", "dd", "br"]);
const SKIP_TAGS = new Set(["script", "style", "noscript", "head", "title", "template"]);

interface Node {
  type: string;
  data?: string;
  name?: string;
  children?: Node[];
}

/**
 * Renders HTML as readable plain text: block elements start new lines, list items get a dash,
 * whitespace is collapsed, entities are decoded. Safe on unsanitised input.
 */
export function htmlToText(html: string): string {
  const root = parseDocument(html, { decodeEntities: true }) as unknown as Node;
  let out = "";
  const walk = (node: Node): void => {
    if (node.type === "text") {
      const text = (node.data ?? "").replace(/\s+/g, " ");
      // Whitespace between blocks is layout, not content.
      if (text.trim() === "" && (out === "" || out.endsWith("\n"))) return;
      out += text;
      return;
    }
    if (node.type !== "tag" && node.type !== "root") return;
    const name = node.name ?? "";
    if (SKIP_TAGS.has(name)) return;
    const paragraph = PARAGRAPH_TAGS.has(name);
    const line = LINE_TAGS.has(name);
    if ((paragraph || line) && out !== "" && !out.endsWith("\n")) out += "\n";
    if (name === "li") out += "- ";
    for (const child of node.children ?? []) walk(child);
    if (paragraph) out += "\n\n";
    else if (line) out += "\n";
  };
  walk(root);
  return out
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
