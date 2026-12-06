import type { ActionOptions } from "../events";

/** URLs set by `navigate` where the document's own URL cannot change (see `pageUrl`). */
const virtualUrls = new WeakMap<Document, string>();

/**
 * The URL a replayed page is at: the document URL, or the one `navigate` moved to when the
 * document cannot change its query itself (frames load as `about:srcdoc`).
 */
export function pageUrl(doc: Document): string {
  const virtual = virtualUrls.get(doc);
  if (virtual === undefined) return doc.URL;
  // The fragment is the document's own: page scripts may change it after `navigate`.
  const url = new URL(virtual);
  url.hash = doc.location?.hash ?? "";
  return url.href;
}

/**
 * Moves to another query and/or hash of the same page, never to another document.
 *
 * The query changes with `history.pushState` where the document allows it (http and https
 * pages). Where it does not, such as `about:srcdoc` frames, the new URL is kept as a virtual URL
 * that `pageUrl` returns. Either way a `popstate` follows, as a client-side router would see it.
 * The hash goes through `location.hash`, so `hashchange`, `:target` and the anchor scroll behave
 * as for a user; `pageUrl` reads it from the document.
 */
export function navigate(doc: Document, { hash, query }: ActionOptions<"navigate">): void {
  const win = doc.defaultView;
  if (!win) throw new Error("navigate: the document has no window");
  if (hash === undefined && query === undefined)
    throw new Error("navigate: needs a hash or a query");
  if (query !== undefined) {
    const url = new URL(pageUrl(doc));
    url.search = query;
    try {
      win.history.pushState(win.history.state, "", url.href);
      virtualUrls.delete(doc);
    } catch {
      virtualUrls.set(doc, url.href);
    }
    win.dispatchEvent(new PopStateEvent("popstate", { state: win.history.state as unknown }));
  }
  if (hash !== undefined) win.location.hash = hash;
}
