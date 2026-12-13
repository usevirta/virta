import type { FrameDocumentInput } from "../../../canvas/frame/FrameHost";

type Compose = (input: FrameDocumentInput) => string;

/**
 * Cache composed documents, never iframe instances. The full input identifies a render
 * revision, including nested sources, variant markup, tokens and resolved asset versions.
 * A new runtime has a different composer and cannot reuse the previous documents.
 */
export function createPreviewCache(maxChars = 8_000_000) {
  const documents = new Map<string, string>();
  let size = 0;
  let runtime: Compose | undefined;
  return (compose: Compose, input: FrameDocumentInput) => {
    if (runtime !== compose) {
      runtime = compose;
      documents.clear();
      size = 0;
    }
    if (input.resolveAsset && input.assets === undefined) return compose(input);
    const key = JSON.stringify(input);
    const hit = documents.get(key);
    if (hit !== undefined) {
      documents.delete(key);
      documents.set(key, hit);
      return hit;
    }
    const html = compose(input);
    const weight = key.length + html.length;
    if (weight > maxChars) return html;
    for (const [old, value] of documents) {
      if (size + weight <= maxChars) break;
      documents.delete(old);
      size -= old.length + value.length;
    }
    documents.set(key, html);
    size += weight;
    return html;
  };
}
