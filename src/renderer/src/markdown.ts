import DOMPurify from "dompurify";
import { marked } from "marked";

/**
 * Render agent Markdown (GFM) and strip anything unsafe before insertion.
 *
 * Agent output is untrusted model text: raw HTML, images, and scripts are
 * removed so a reply can never execute script in the pet window. Links are
 * kept and opened by the caller through the validated URL bridge.
 */
export function renderMarkdown(text: string): string {
  const html = marked.parse(text, { gfm: true, breaks: true, async: false });
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: [
      "img",
      "svg",
      "style",
      "iframe",
      "form",
      "input",
      "button",
      "video",
      "audio",
      "object",
    ],
    FORBID_ATTR: ["style", "srcset"],
  });
}
