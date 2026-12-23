/**
 * Import Mermaid's inert SVG output as one SVG, never arbitrary HTML.
 * Mermaid 13 builds SVG from parsed data without an HTML sanitizer; this is an
 * artifact-shape check, not a substitute for Mermaid's output guarantees.
 */
export function parseSanitizedMermaidSvg(svg: string): SVGSVGElement {
  const parsed = new DOMParser().parseFromString(svg, "text/html");
  const root = parsed.body.firstElementChild;
  if (!(root instanceof SVGSVGElement) || parsed.body.childElementCount !== 1) {
    throw new Error("Mermaid did not return a single SVG diagram.");
  }
  return document.importNode(root, true);
}
