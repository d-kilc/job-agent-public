import { describe, expect, it } from "vitest";
import { htmlToText, sanitizeHtml, unescapeHtml } from "./html.ts";

describe("unescapeHtml", () => {
  it("decodes one level of entity escaping, as Greenhouse content needs", () => {
    expect(unescapeHtml("&lt;p&gt;Tom &amp;amp; Jerry&lt;/p&gt;")).toBe("<p>Tom &amp; Jerry</p>");
  });
});

describe("sanitizeHtml", () => {
  it("drops scripts, event handlers, styles and images but keeps structure and links", () => {
    const dirty =
      '<p onclick="x()">Hi <script>alert(1)</script><img src="x"><a href="https://a.io" target="_blank">a</a></p><style>p{}</style>';
    expect(sanitizeHtml(dirty)).toBe('<p>Hi <a href="https://a.io">a</a></p>');
  });

  it("refuses javascript:, data: and protocol-relative links", () => {
    expect(sanitizeHtml('<a href="javascript:alert(1)">x</a>')).toBe("<a>x</a>");
    expect(sanitizeHtml('<a href="data:text/html,hi">x</a>')).toBe("<a>x</a>");
    expect(sanitizeHtml('<a href="//evil.example/x">x</a>')).toBe("<a>x</a>");
    expect(sanitizeHtml('<a href="mailto:jobs@example.com">x</a>')).toBe(
      '<a href="mailto:jobs@example.com">x</a>',
    );
  });

  it("keeps lists, headings and tables", () => {
    const html = "<h2>Role</h2><ul><li>One</li></ul><table><tr><td>a</td></tr></table>";
    expect(sanitizeHtml(html)).toBe(
      "<h2>Role</h2><ul><li>One</li></ul><table><tr><td>a</td></tr></table>",
    );
  });
});

describe("htmlToText", () => {
  it("renders blocks on their own lines and list items with a dash", () => {
    const html =
      "<p><strong>What you'll do</strong></p>\n<ul>\n<li>Ship   things</li>\n<li>Review&nbsp;PRs</li>\n</ul><p>Pay: $1 &amp; up</p>";
    expect(htmlToText(html)).toBe("What you'll do\n\n- Ship things\n- Review PRs\n\nPay: $1 & up");
  });

  it("ignores script and style contents and collapses blank runs", () => {
    expect(
      htmlToText("<div>a</div><script>var x</script><style>p{}</style><div></div><div>b</div>"),
    ).toBe("a\n\nb");
  });

  it("returns plain text unchanged apart from whitespace", () => {
    expect(htmlToText("  just   text ")).toBe("just text");
  });
});
