import { ComponentDefinition } from "@virta/components/definition";
import { lightComponentCss } from "@virta/components/light-css";
import {
  assetRefKey,
  rewriteHtml,
  usedComponentDefinitions,
  type AssetReference,
  type FrameComponentDefinition,
} from "@virta/render";
import { rewriteCssAssets, rewriteUrlValue } from "@virta/render/assets";
import {
  ConflictError,
  renderableComponents,
  type Component,
  type ComponentSource,
  type ProjectDocAccessor,
} from "@virta/schema";
import { z } from "zod";
import { browserBundle } from "./bundle";
import { COMPONENTS_PATH, type FileTree } from "./file-tree";
import type { PageResources } from "./pages";

export interface ComponentResources extends PageResources {
  /** Effective pinned sources in link order, including per-component version overrides. */
  libraryComponents?: readonly FrameComponentDefinition[];
}

function lazyDefinition(
  component: Component,
  load: () => ComponentSource,
): FrameComponentDefinition {
  let source: ComponentSource | undefined;
  const read = () => (source ??= load());
  return {
    ...component,
    get template() {
      return read().template;
    },
    get css() {
      return read().css;
    },
    get js() {
      return read().js;
    },
  };
}

export function exportComponents(
  project: ProjectDocAccessor,
  tree: FileTree,
  resources: ComponentResources,
  pageTexts: readonly string[],
  read: (component: Component) => ComponentSource,
  keepVids: boolean,
) {
  const local = renderableComponents(project).map((component) =>
    lazyDefinition(component, () => read(component)),
  );
  const used = usedComponentDefinitions(
    [...local, ...(resources.libraryComponents ?? [])],
    pageTexts,
  );
  const definitions: ComponentDefinition[] = [];
  const markup: string[] = [];
  const styles: string[] = [];
  const imports: string[] = [];
  if (used.length) tree.set("components/engine.js", browserBundle("@virta/components/standalone"));
  for (const raw of used) {
    const definition = ComponentDefinition.parse(raw);
    const { tag } = definition;
    const path = `components/${tag}.js`;
    const sheet = `components/${tag}.css`;
    const resolve = (from: string) => (ref: AssetReference) => {
      const url = resources.resolveAsset?.(ref, from);
      if (!url) throw new ConflictError(`resolveAsset failed for asset://${assetRefKey(ref)}`);
      return url;
    };
    function html(text: string) {
      const result = rewriteHtml(text, {
        stripVids: !keepVids,
        resolveAsset: resolve(path),
        customElementAssets: true,
      });
      markup.push(result);
      return result;
    }
    definition.template = html(definition.template);
    for (const slot of definition.slots)
      if (slot.default !== undefined) slot.default = html(slot.default);
    for (const prop of definition.props) {
      if (prop.type === "asset" && typeof prop.default === "string")
        prop.default = rewriteUrlValue(prop.default, resolve(path));
    }
    definition.css = rewriteCssAssets(definition.css, resolve(sheet));
    definitions.push(definition);
    styles.push(definition.css);
    tree.set(
      sheet,
      definition.encapsulation === "light"
        ? lightComponentCss(tag, definition.css)
        : definition.css,
    );
    const js = z.string().optional().parse(raw.js);
    const hook = js?.trim() ? `, function (element, context) {\n${js}\n}` : "";
    tree.set(
      path,
      `import { register } from "./engine.js";\nregister(${JSON.stringify(definition)}, new URL("./${tag}.css", import.meta.url).href${hook});\n`,
    );
    imports.push(`import "./${tag}.js";\n`);
  }
  tree.set(COMPONENTS_PATH, imports.join(""));
  return { markup, styles, definitions, originals: used };
}
