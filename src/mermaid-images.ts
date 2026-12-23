import mermaid from "mermaid";

/** Inspect parsed metadata, not source text: Mermaid accepts YAML quoting and escapes. */
export async function hasRemoteMermaidImages(text: string, baseUrl: string): Promise<boolean> {
  // Keep the version-specific model access here, and fail closed if Mermaid
  // changes the flowchart model's image fields.
  const prepared = await mermaid.prepare(text);
  const diagramType: unknown = prepared.diagramType;
  if (typeof diagramType !== "string") {
    throw new Error("Cannot check this diagram's image policy safely.");
  }
  if (!diagramType.startsWith("flowchart")) return false;
  const model: unknown = prepared.parse.model;
  if (typeof model !== "object" || model === null || !("vertices" in model)) {
    throw new Error("Cannot check this diagram's image policy safely.");
  }
  const vertices: unknown = model.vertices;
  if (!Array.isArray(vertices)) {
    throw new Error("Cannot check this diagram's image policy safely.");
  }
  const base = new URL(baseUrl);
  let remote = false;
  for (const value of vertices) {
    const vertex: unknown = value;
    if (typeof vertex !== "object" || vertex === null) {
      throw new Error("Cannot check this diagram's image policy safely.");
    }
    const metadata = "metadata" in vertex ? vertex.metadata : undefined;
    if (metadata !== undefined) {
      if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) {
        throw new Error("Cannot check this diagram's image policy safely.");
      }
      if ("img" in metadata && metadata.img !== null && metadata.img !== undefined && typeof metadata.img !== "string") {
        throw new Error("Diagram image URLs must be strings.");
      }
    }
    const img = "img" in vertex ? vertex.img : undefined;
    if (img === undefined || img === null) continue;
    if (typeof img !== "string") {
      throw new Error("Diagram image URLs must be strings.");
    }
    const url = new URL(img, base);
    if ((url.protocol === "http:" || url.protocol === "https:") && url.origin !== base.origin) {
      remote = true;
    }
  }
  return remote;
}
