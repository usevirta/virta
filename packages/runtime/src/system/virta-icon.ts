/** The composer puts its manifest before the blocking runtime script. */
export function installIcons(
  manifest: Readonly<Record<string, string>>,
  warn: (name: string) => void,
) {
  customElements.define(
    "virta-icon",
    class extends HTMLElement {
      static observedAttributes = ["name"];
      private request?: AbortController;

      connectedCallback() {
        void this.renderIcon();
      }
      disconnectedCallback() {
        this.request?.abort();
      }
      attributeChangedCallback() {
        if (this.isConnected) void this.renderIcon();
      }

      private async renderIcon() {
        this.request?.abort();
        this.replaceChildren();
        const name = this.getAttribute("name") ?? "";
        const url = manifest[name];
        if (!Object.hasOwn(manifest, name) || !url) {
          warn(name);
          return;
        }
        const request = new AbortController();
        this.request = request;
        try {
          const response = await fetch(url, {
            signal: request.signal,
            credentials: "omit",
            redirect: "error",
          });
          if (
            !response.ok ||
            response.headers.get("content-type")?.split(";")[0] !== "image/svg+xml"
          )
            throw new Error();
          const svg = new DOMParser().parseFromString(
            await response.text(),
            "image/svg+xml",
          ).documentElement;
          if (!(svg instanceof SVGSVGElement)) throw new Error();
          if (request.signal.aborted) return;
          for (const node of [svg, ...svg.querySelectorAll<SVGElement>("*")]) {
            node.removeAttribute("color");
            node.style.removeProperty("color");
            for (const paint of ["fill", "stroke"] as const) {
              const value = node.style[paint] || node.getAttribute(paint);
              if (value && value !== "none") node.style[paint] = "currentColor";
            }
          }
          if (!svg.style.fill && !svg.hasAttribute("fill")) svg.style.fill = "currentColor";
          if (!svg.hasAttribute("width")) svg.setAttribute("width", "1em");
          if (!svg.hasAttribute("height")) svg.setAttribute("height", "1em");
          this.replaceChildren(document.importNode(svg, true));
        } catch {
          if (!request.signal.aborted) warn(name);
        }
      }
    },
  );
}
