// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./markdown";

describe("renderMarkdown", () => {
  it("renders emphasis, headings, and line breaks", () => {
    const html = renderMarkdown(
      "**bold** and *italic*\n\n# Heading\n\nline one\nline two",
    );
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<h1>Heading</h1>");
    expect(html).toContain("<br");
  });

  it("renders GFM tables and fenced code", () => {
    const html = renderMarkdown(
      ["| a | b |", "| --- | --- |", "| 1 | 2 |", "", "```js", "x()", "```"].join(
        "\n",
      ),
    );
    expect(html).toContain("<table>");
    expect(html).toContain("<th>a</th>");
    expect(html).toContain("<pre><code");
    expect(html).toContain("x()");
  });

  it("keeps safe links", () => {
    const html = renderMarkdown("[docs](https://example.com/page)");
    expect(html).toContain('href="https://example.com/page"');
  });

  it("strips scripts, images, and inline styles", () => {
    const html = renderMarkdown(
      [
        "<script>alert('x')</script>",
        "<img src=x onerror=alert(1)>",
        '<span style="position:fixed">styled</span>',
        "[bad](javascript:alert(1))",
      ].join("\n\n"),
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain("alert(1)");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("style=");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("styled");
  });
});
