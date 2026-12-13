import { collectAssetRefs } from "@virta/render/assets";
import { usedComponentDefinitions, type FrameComponentDefinition } from "@virta/render/components";
import { iconReferences } from "@virta/render/icons";
import {
  createPageSourceDoc,
  pageSourceDoc,
  type Component,
  type ProjectDocAccessor,
} from "@virta/schema";
import { useEffect, useMemo, useRef, useState } from "react";
import { useFrameEnv } from "../../../canvas/frame/frame-env";
import {
  createFrameHost,
  FRAME_REFERRER_POLICY,
  FRAME_SANDBOX,
  type FrameDocumentInput,
  type FrameHost,
} from "../../../canvas/frame/FrameHost";
import { useAssetResolver } from "../../../canvas/frame/useAssetResolver";
import { useComponentDefs } from "../../../canvas/frame/useComponentDefs";
import { useFrameTokenAttributes, useTokenSheet } from "../../../canvas/frame/useTokenSheet";
import { useT } from "../../../i18n/hooks";
import { Badge, Checkbox, cx, Input, Section, Segmented, Select, useTheme } from "../../../ui";
import { useIconSets } from "../../icons/use-icon-sets";
import { importReferences, useFrameImports } from "../../imports/useFrameImports";
import { useTailwindCss } from "../../tailwind/useTailwindCss";
import {
  defaultPropValue,
  EMPTY_PLAYGROUND,
  previewCells,
  previewHtml,
  previewCss,
  surfaceCss,
  type PreviewSurface,
  type Playground,
} from "./playground";
import type { createPreviewCache } from "./preview-cache";

type FrameProps = {
  cache?: ReturnType<typeof createPreviewCache>;
  publishedTokens?: { css: string; attributes: Readonly<Record<string, string>> };
  /** The project whose library components the markup uses. */
  project: ProjectDocAccessor;
  /** Page markup using components: instances of the library tags. */
  html: string;
  /** Accessible name of the iframe. */
  title: string;
  className?: string;
  /** `content`: as tall as what renders (the preview); `fill`: the size the css gives (thumbnails). */
  fit?: "content" | "fill";
  /** Page css instead of the default one, which follows the interface's color scheme. */
  css?: string;
  managedCss?: string;
  js?: string;
  dataset?: FrameDocumentInput["dataset"];
  staticFallback?: boolean;
  /**
   * The component definitions to render with instead of the project's (a linked library's master
   * at another version, M5-12). Tokens come from the project unless publishedTokens is set.
   */
  definitions?: readonly FrameComponentDefinition[];
};

/** The document the preview frames reload for (their only document). */
const PREVIEW_DOCUMENT = "component-preview";

/**
 * A small page rendered like a frame (sandboxed iframe, render origin runtime, component engine)
 * for component thumbnails, the component editor and the two versions of an offline page.
 * The components come from the project library through the pool (`useComponentDefs`), so an edit of a master
 * shows here as it does in frames. The iframe never takes the pointer or the focus; it is as tall
 * as its content. Its page takes the interface's color scheme, so it stays transparent over the
 * themed background around it and unstyled text reads in dark mode too.
 */
export function PreviewFrame({
  project,
  html,
  title,
  className,
  fit = "content",
  css,
  managedCss = "",
  js = "",
  dataset,
  staticFallback = false,
  definitions,
  cache,
  publishedTokens,
}: FrameProps) {
  const env = useFrameEnv(true);
  const { resolvedTheme } = useTheme();
  // The markup lives in a local page source document, which `useComponentDefs` reads like a page.
  const page = useMemo(() => pageSourceDoc(createPageSourceDoc({}, "system")), []);
  useEffect(() => {
    if (page.get("html") !== html) page.replace("html", html, "system");
    if (page.get("js") !== js) page.replace("js", js, "system");
  }, [page, html, js]);
  useEffect(() => () => page.doc.destroy(), [page]);
  const own = useComponentDefs(definitions ? null : project, page);
  const components = definitions ?? own;
  // The project's tokens in the board preview modes, swapped in like a frame's (08).
  const { css: tailwindCss } = useTailwindCss(project);
  const sets = useIconSets(project);
  const iconRefs = useMemo(() => iconReferences(sets), [sets]);
  const liveCss = useTokenSheet(project).css;
  const tokensCss = publishedTokens?.css ?? liveCss;
  const liveAttributes = useFrameTokenAttributes(project, undefined);
  const htmlAttributes = publishedTokens?.attributes ?? liveAttributes;
  // External imports: their tags render in previews as in pages.
  const { imports, importAllowlist } = useFrameImports(project);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [host, setHost] = useState<FrameHost | null>(null);
  const [height, setHeight] = useState<number | null>(null);
  const ready = env !== null && env !== "failed" ? env : null;
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe || ready === null) return;
    const created = createFrameHost({
      iframe,
      compose: cache ? (input) => cache(ready.compose, input) : ready.compose,
    });
    const unsubscribe = created.subscribe(() => {
      setHeight(created.getState().height);
    });
    setHost(created);
    return () => {
      unsubscribe();
      created.dispose();
      setHost(null);
    };
  }, [ready, cache]);

  // The `asset://` references of the components' templates and css are signed like a frame's:
  // the preview waits for an answer for each, and a new answer reloads it.
  const { store: assetUrls, version: assetsVersion } = useAssetResolver();
  const [assetConsumer] = useState(() => ({}));
  useEffect(() => {
    if (!assetUrls) return;
    return () => {
      assetUrls.release(assetConsumer);
    };
  }, [assetUrls, assetConsumer]);

  useEffect(() => {
    if (!host || components === null) return;
    const input: FrameDocumentInput = {
      dataset,
      source: { html, css: css ?? previewCss(resolvedTheme), js, managedCss },
      components,
      iconRefs,
      tokensCss,
      tailwindCss,
      htmlAttributes,
      ...(imports.length > 0 ? { imports } : {}),
      ...(importAllowlist.length > 0 ? { importAllowlist } : {}),
    };
    if (assetUrls) {
      const references = [
        ...Object.values(iconRefs).map((id) => ({ kind: "id" as const, id })),
        ...collectAssetRefs({
          css: [tokensCss, input.source.css, managedCss],
          html,
          components: usedComponentDefinitions(components, [html, js]),
        }),
        ...importReferences(imports),
      ];
      assetUrls.use(assetConsumer, references);
      if (references.length > 0) {
        if (!assetUrls.settled(references)) return;
        input.resolveAsset = assetUrls.resolve;
        input.assets = assetUrls.keyOf(references);
      }
    }
    host.update(input, PREVIEW_DOCUMENT);
  }, [
    host,
    dataset,
    html,
    components,
    resolvedTheme,
    css,
    js,
    managedCss,
    tokensCss,
    tailwindCss,
    htmlAttributes,
    imports,
    importAllowlist,
    assetUrls,
    iconRefs,
    assetsVersion,
    assetConsumer,
  ]);

  // A restored branch can open before the render origin is reachable. Keep a static,
  // script-free preview in a separate sandbox until the runtime can take over.
  if (!ready && staticFallback) {
    const styles = [tokensCss, tailwindCss, css, managedCss]
      .join("\n")
      .replace(/<\/style/gi, "<\\/style");
    return (
      <iframe
        key="static"
        className={cx("ce-frame", className)}
        title={title}
        sandbox=""
        referrerPolicy={FRAME_REFERRER_POLICY}
        tabIndex={-1}
        inert
        srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><style>${styles}</style><body>${html}</body>`}
      />
    );
  }
  return (
    <iframe
      ref={iframeRef}
      className={cx("ce-frame", className)}
      title={title}
      sandbox={FRAME_SANDBOX}
      referrerPolicy={FRAME_REFERRER_POLICY}
      tabIndex={-1}
      inert
      style={fit === "fill" || height === null ? undefined : { height }}
    />
  );
}

type SectionProps = { project: ProjectDocAccessor; component: Component };

/**
 * The live preview of the component editor: every variant combination (`variantCombos`) with the
 * playground props, re-rendered on each edit of the master. The playground narrows an axis to one
 * value or shows them all, and sets each prop by type; it is local to this view.
 */
export function ComponentPreviewSection({ project, component }: SectionProps) {
  const t = useT("common");
  const [playground, setPlayground] = useState<Playground>(EMPTY_PLAYGROUND);
  const [surface, setSurface] = useState<PreviewSurface>("light");
  const cells = previewCells(component, playground, t("components.editor.preview.defaultCaption"));
  const html = previewHtml(component.tag, cells);
  const axes = (component.variants ?? []).filter((axis) => axis.values.length > 0);
  const setAxis = (name: string, value: string | null) => {
    setPlayground((current) => ({ ...current, axes: { ...current.axes, [name]: value } }));
  };
  const setProp = (name: string, value: string | boolean) => {
    setPlayground((current) => ({ ...current, props: { ...current.props, [name]: value } }));
  };
  return (
    <Section
      title={
        <>
          {t("components.editor.preview.title")}{" "}
          <Badge>{t("components.editor.preview.variants", { count: cells.length })}</Badge>
        </>
      }
      actions={
        <Segmented
          aria-label={t("libraryPage.background")}
          value={surface}
          options={[
            { value: "light", label: t("libraryPage.light") },
            { value: "sand", label: t("libraryPage.sand") },
            { value: "dark", label: t("libraryPage.dark") },
          ]}
          onValueChange={setSurface}
        />
      }
    >
      <div className="ce-pv">
        <PreviewFrame
          project={project}
          html={html}
          css={surfaceCss(surface)}
          title={t("components.editor.preview.frame", { tag: component.tag })}
        />
      </div>
      {axes.length + component.props.length === 0 ? null : (
        <div
          className="ce-play"
          role="group"
          aria-label={t("components.editor.preview.playground")}
        >
          {axes.map((axis) => (
            <label key={`axis:${axis.name}`} className="ce-play__item">
              <span className="v-mono">{axis.name}</span>
              <Select
                size="sm"
                aria-label={axis.name}
                value={playground.axes[axis.name] ?? ""}
                onChange={(event) => {
                  setAxis(axis.name, event.target.value === "" ? null : event.target.value);
                }}
              >
                <option value="">{t("components.editor.preview.allValues")}</option>
                {axis.values.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </Select>
            </label>
          ))}
          {component.props.map((prop) => {
            const value = playground.props[prop.name] ?? defaultPropValue(prop);
            return (
              <label key={`prop:${prop.name}`} className="ce-play__item">
                <span className="v-mono">{prop.name}</span>
                {prop.type === "boolean" ? (
                  <Checkbox
                    checked={value === true}
                    onChange={(event) => {
                      setProp(prop.name, event.target.checked);
                    }}
                  />
                ) : prop.type === "enum" ? (
                  <Select
                    size="sm"
                    value={String(value)}
                    onChange={(event) => {
                      setProp(prop.name, event.target.value);
                    }}
                  >
                    {(prop.options ?? []).map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Input
                    size="sm"
                    value={String(value)}
                    inputMode={prop.type === "number" ? "decimal" : undefined}
                    onChange={(event) => {
                      setProp(prop.name, event.target.value);
                    }}
                  />
                )}
              </label>
            );
          })}
        </div>
      )}
    </Section>
  );
}
