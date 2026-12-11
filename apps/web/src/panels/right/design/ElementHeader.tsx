import { initialsOf } from "../../../app/layout/initials";
import { useT } from "../../../i18n/hooks";
import { holderColor } from "../../../locks/holder";
import { Avatar, Badge, Icon, Tooltip } from "../../../ui";
import type { VisualElement } from "../../../editor/visual/useSelectedElement";

/** Private-use placeholder marking where the bold name goes in a translated sentence. */
const NAME_SLOT = "\uE000";

/** Below this width a breakpoint shows the mobile icon, as frame labels do. */
const MOBILE_WIDTH = 768;

/** A sentence translated with `{ name: NAME_SLOT }`, showing `name` in bold. */
function withBoldName(text: string, name: string) {
  const [before = "", after = ""] = text.split(NAME_SLOT);
  return (
    <span>
      {before}
      <b>{name}</b>
      {after}
    </span>
  );
}

/**
 * Head of the Design tab for an element selected in edit mode (mock `.ed-elhead`): breadcrumbs of
 * its ancestors in the page source, its tag and vid, whether it can be edited, the breakpoint
 * style edits go to, and who holds the page lock when it is someone else (mock `.ed-ro`).
 */
export function ElementHeader({ element }: { element: VisualElement }) {
  const t = useT("common");
  const { breakpoint, lock } = element;
  const slot = { name: NAME_SLOT };
  const breakpointName = breakpoint
    ? breakpoint.base
      ? t("design.element.allSizes")
      : breakpoint.breakpoint.name
    : null;
  return (
    <div className="vd-head">
      {element.ancestors.length > 0 ? (
        <nav className="vd-crumbs" aria-label={t("design.element.ancestors")}>
          {element.ancestors.map((ancestor) => {
            const label = ancestor.className
              ? `${ancestor.tag}.${ancestor.className}`
              : ancestor.tag;
            return (
              <span key={ancestor.vid} className="vd-crumbs__item">
                <button
                  type="button"
                  aria-label={t("design.element.selectAncestor", { label })}
                  onClick={() => {
                    element.selectElement({ vid: ancestor.vid, tag: ancestor.tag });
                  }}
                >
                  {label}
                </button>
                <Icon name="chevR" size="sm" />
              </span>
            );
          })}
        </nav>
      ) : null}
      <div className="vd-head__row">
        <span className="vd-tag">{`<${element.tag}>`}</span>
        {element.vid !== null ? (
          <Tooltip content={t("design.element.vidTip")}>
            <span className="vd-vid" tabIndex={0} data-testid="design-element-vid">
              {element.vid}
            </span>
          </Tooltip>
        ) : null}
        {lock.canWrite && element.vid !== null ? (
          <Badge tone="accent">
            <Icon name="lock" size="sm" />
            {t("design.element.lockedByYou")}
          </Badge>
        ) : (
          <Badge tone="warning">
            <Icon name="eye" size="sm" />
            {t("design.element.viewOnly")}
          </Badge>
        )}
      </div>
      {breakpoint && breakpointName !== null ? (
        <div className="vd-bp" data-testid="design-breakpoint">
          <Icon
            name={breakpoint.breakpoint.width < MOBILE_WIDTH ? "mobile" : "desktop"}
            size="sm"
          />
          {withBoldName(
            breakpoint.base
              ? t("design.element.appliesToBase", slot)
              : t("design.element.appliesTo", slot),
            breakpointName,
          )}
          {breakpoint.media ? (
            <code className="vd-bp__media">{`@media ${breakpoint.media}`}</code>
          ) : null}
        </div>
      ) : null}
      {lock.lockedBy ? (
        <div className="vd-ro" role="status">
          <Avatar
            name={lock.lockedBy.name}
            initials={initialsOf(lock.lockedBy.name, "")}
            color={holderColor(lock.lockedBy)}
            agent={lock.lockedBy.agent}
            size="sm"
            aria-hidden="true"
            role="presentation"
          />
          {withBoldName(t("design.element.heldBy", slot), lock.lockedBy.name)}
        </div>
      ) : null}
    </div>
  );
}
