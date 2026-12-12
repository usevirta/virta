import { useWantInspectTokens } from "../../../canvas/frame/inspect-demand";
import { useComponentCatalog } from "../../../editor/code/useComponentCatalog";
import { useT } from "../../../i18n/hooks";
import { definePanel } from "../../../shell/panels/registry";
import {
  Badge,
  Button,
  EmptyState,
  Icon,
  Section,
  Select,
  Swatch,
  Text,
  Tooltip,
  useToast,
} from "../../../ui";
import { useLeftPanel } from "../../left/left-context";
import {
  computedCssText,
  declarationOf,
  displayedSnippet,
  INSPECT_GROUPS,
  isDefaultValue,
  tokensIn,
  unboundDeclarations,
  type PickableElement,
} from "./inspect-model";
import { useInspection, type InspectedTarget } from "./useInspection";
import type { ComponentCatalog } from "../../../editor/code/completions/components";
import "./inspect.css";

const label = (element: PickableElement) =>
  `${element.tag}${element.className ? `.${element.className}` : ""} · ${element.vid}`;

/** The library an origin comes from, with its version when it has one. */
const libraryLabel = (component: { library: string; version: string | null }) =>
  component.version ? `${component.library} ${component.version}` : component.library;

/** A value a swatch can show: the browser parses it as a color. */
const isColor = (value: string) =>
  value !== "" && typeof CSS !== "undefined" && CSS.supports("color", value);

function useCopy(): (text: string) => void {
  const t = useT("common");
  const toast = useToast();
  return (text) => {
    navigator.clipboard.writeText(text).then(
      () => {
        toast({ message: t("inspect.copied"), icon: "check" });
      },
      () => {
        toast({ message: t("inspect.copyFailed"), icon: "warning" });
      },
    );
  };
}

type TargetProps = {
  target: InspectedTarget;
  pageName: string;
  /** The component tags the project sees: the library an origin comes from. */
  catalog: ComponentCatalog | null;
};

function Target({ target, pageName, catalog }: TargetProps) {
  const t = useT("common");
  const copy = useCopy();
  const known = target.origin ? catalog?.get(target.origin.tag) : undefined;
  const unbound = unboundDeclarations(target.declarations ?? {});
  const tokens = target.computed?.tokens ?? [];

  return (
    <>
      <div className="ins-box">
        <div className="ins-row">
          <span className="ins-key">{t("inspect.vid")}</span>
          {target.vid === null ? (
            <Text tone="muted">{t("inspect.noVid")}</Text>
          ) : (
            <>
              <code className="ins-vid" data-testid="inspect-vid">
                {target.vid}
              </code>
              <span className="ins-grow" />
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (target.vid !== null) copy(target.vid);
                }}
              >
                <Icon name="copy" />
                {t("inspect.copy")}
              </Button>
            </>
          )}
        </div>
        <div className="ins-row">
          <span className="ins-key">{t("inspect.page")}</span>
          <Text ellipsis>{pageName}</Text>
        </div>
        <div className="ins-row">
          <span className="ins-key">{t("inspect.origin")}</span>
          {target.origin ? (
            <span className="ins-origin" data-testid="inspect-origin">
              <Badge tone="accent">
                <Icon name="component" size="sm" />
                {known?.name ?? target.origin.tag}
              </Badge>
              <Text tone="muted" className="ins-sub">
                {known
                  ? target.origin.self
                    ? t("inspect.originSelf", {
                        tag: known.tag,
                        library: libraryLabel(known),
                      })
                    : t("inspect.originInside", {
                        tag: known.tag,
                        library: libraryLabel(known),
                      })
                  : target.origin.self
                    ? t("inspect.componentSelf")
                    : t("inspect.componentInside")}
              </Text>
            </span>
          ) : (
            <Text tone="muted" className="ins-sub">
              {t("inspect.plainElement")}
            </Text>
          )}
        </div>
      </div>

      {target.declarations === null ? (
        <div className="ins-note ins-note--warn" role="status">
          <Icon name="warning" />
          <span>{t("inspect.managedInvalid")}</span>
        </div>
      ) : unbound.size > 0 ? (
        <div className="ins-note ins-note--warn" role="status" data-testid="inspect-unbound">
          <Icon name="warning" />
          <span>
            <b>{t("inspect.unbound", { count: unbound.size })}</b>{" "}
            {t("inspect.unboundBody", { properties: [...unbound].join(", ") })}
          </span>
        </div>
      ) : (
        <div className="ins-note ins-note--ok" role="status">
          <Icon name="checkCircle" />
          <span>{t("inspect.allBound")}</span>
        </div>
      )}

      {target.missing ? (
        <div className="ins-note" role="status">
          <Icon name="info" />
          <span>{t("inspect.missing")}</span>
        </div>
      ) : null}

      <div>
        <div className="ins-label">{t("inspect.tokensUsed")}</div>
        <ul className="ins-tokens" aria-label={t("inspect.tokensUsed")}>
          {tokens.length === 0 ? (
            <li>
              <Text tone="muted" className="ins-sub">
                {target.computed ? t("inspect.noTokens") : t("inspect.measuring")}
              </Text>
            </li>
          ) : (
            tokens.map((token) => (
              <li key={token.name} className="ins-token">
                {isColor(token.value) ? <Swatch color={token.value} /> : null}
                {token.name}
              </li>
            ))
          )}
        </ul>
      </div>
    </>
  );
}

/**
 * The Inspect tab (04 · Inspect), the developer's view of the selected element, like Figma's Dev
 * Mode: vid, page, component of origin, tokens used, computed CSS and the HTML from the source.
 * Values written in `managedCss` without a token are flagged. Read only, viewers included: it
 * never takes the page lock.
 */
export function InspectTab() {
  const t = useT("common");
  const inspection = useInspection();
  const catalog = useComponentCatalog(useLeftPanel()?.project ?? null);
  useWantInspectTokens();
  if (inspection.status === "none") {
    return (
      <EmptyState icon="inspect" title={t("inspect.emptyTitle")} className="shell-tab-empty">
        {t("inspect.emptyBody")}
      </EmptyState>
    );
  }
  const { target, elements, pick, pageName } = inspection;
  const vid = target?.vid ?? "";
  return (
    <div className="ins" data-testid="inspect-tab">
      <Section title={t("inspect.element")}>
        <div className="ins-stack">
          <Select
            size="sm"
            aria-label={t("inspect.element")}
            value={vid}
            onChange={(event) => {
              const element = elements.find((e) => e.vid === event.target.value);
              if (element) pick(element);
            }}
          >
            {vid === "" ? <option value="">{t("inspect.pickPlaceholder")}</option> : null}
            {elements.map((element) => (
              <option key={element.vid} value={element.vid}>
                {label(element)}
              </option>
            ))}
          </Select>
          {target ? (
            <Target target={target} pageName={pageName} catalog={catalog} />
          ) : (
            <Text tone="muted" className="ins-sub" as="p">
              {t("inspect.pickBody")}
            </Text>
          )}
        </div>
      </Section>
      {target ? <ComputedCss target={target} /> : null}
      {target ? <HtmlSnippet target={target} /> : null}
    </div>
  );
}

function ComputedCss({ target }: { target: InspectedTarget }) {
  const t = useT("common");
  const copy = useCopy();
  const styles = target.computed?.styles ?? {};
  const declarations = target.declarations ?? {};
  const unbound = unboundDeclarations(declarations);
  const groups = INSPECT_GROUPS.map((group) => ({
    id: group.id,
    title: t(`inspect.groups.${group.id}`),
    properties: group.properties.filter(
      (property) =>
        styles[property] !== undefined &&
        (!isDefaultValue(property, styles[property], styles) ||
          declarationOf(property, declarations) !== null),
    ),
  })).filter((group) => group.properties.length > 0);
  return (
    <Section
      title={t("inspect.computedCss")}
      actions={
        <Button
          variant="ghost"
          size="sm"
          disabled={groups.length === 0}
          onClick={() => {
            copy(computedCssText(styles, groups));
          }}
        >
          <Icon name="copy" />
          {t("inspect.copyCss")}
        </Button>
      }
    >
      {target.computed === null ? (
        <Text tone="muted" className="ins-sub" as="p">
          {target.missing ? t("inspect.missing") : t("inspect.measuring")}
        </Text>
      ) : (
        groups.map((group) => (
          <div key={group.id} className="ins-group">
            <div className="ins-label">{group.title}</div>
            <dl className="ins-kv" aria-label={group.title}>
              {group.properties.map((property) => {
                const declared = declarationOf(property, declarations);
                const token = declared ? tokensIn(declared.value)[0] : undefined;
                const flagged = declared !== null && unbound.has(declared.property);
                return (
                  <div key={property} className="ins-kv__row" data-flagged={flagged || undefined}>
                    <dt>{property}</dt>
                    <dd>
                      {flagged ? (
                        <Tooltip content={t("inspect.unboundTip")}>
                          <span
                            className="ins-flag"
                            role="img"
                            tabIndex={0}
                            aria-label={t("inspect.unboundTip")}
                          >
                            <Icon name="warning" size="sm" />
                          </span>
                        </Tooltip>
                      ) : null}
                      {token ? <span className="ins-token">{token}</span> : null}
                      <span className="ins-val">{styles[property]}</span>
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>
        ))
      )}
    </Section>
  );
}

function HtmlSnippet({ target }: { target: InspectedTarget }) {
  const t = useT("common");
  const copy = useCopy();
  const snippet = target.snippet;
  return (
    <Section
      title={t("inspect.html")}
      actions={
        <Button
          variant="ghost"
          size="sm"
          disabled={snippet === null}
          onClick={() => {
            if (snippet !== null) copy(snippet);
          }}
        >
          <Icon name="copy" />
          {t("inspect.copyHtml")}
        </Button>
      }
    >
      {snippet === null ? (
        <Text tone="muted" className="ins-sub" as="p">
          {t("inspect.notInSource")}
        </Text>
      ) : (
        <pre className="ins-code" data-testid="inspect-html">
          {displayedSnippet(snippet)}
        </pre>
      )}
    </Section>
  );
}

definePanel({
  id: "inspector.inspect",
  titleKey: "shell.tabs.inspect",
  icon: "inspect",
  placement: "inspector-tab",
  order: 40,
  component: InspectTab,
});
