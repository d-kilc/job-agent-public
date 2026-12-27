import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SafeHtml } from "./SafeHtml.tsx";
import { sanitizeHtml } from "./sanitize.ts";

describe("sanitizeHtml", () => {
  it("strips scripts, event handlers, inline styles and javascript: links", () => {
    const html =
      '<p onclick="x()" style="color:red">Hi <script>alert(1)</script><a href="javascript:alert(1)">x</a>' +
      '<img src=x onerror="alert(1)"><iframe src="https://evil.example"></iframe></p>';
    const out = sanitizeHtml(html);
    expect(out).not.toMatch(/script|onclick|onerror|style=|iframe|javascript:/);
    expect(out).toContain("<p>Hi ");
  });

  it("keeps formatting and makes links open safely in a new tab", () => {
    const out = sanitizeHtml('<ul><li><b>Go</b> <a href="https://acme.example/x">x</a></li></ul>');
    expect(out).toContain("<b>Go</b>");
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
  });

  it("renders through the component", () => {
    const { container } = render(<SafeHtml html="<p>ok<style>p{}</style></p>" />);
    expect(container.innerHTML).toBe("<div><p>ok</p></div>");
  });
});
