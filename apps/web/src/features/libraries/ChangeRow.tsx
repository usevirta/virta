import { useT } from "../../i18n/hooks";
import { Badge, type BadgeTone } from "../../ui";
import type { LibraryChange } from "./libraries-api";

const TONES: Record<LibraryChange["change"], BadgeTone> = {
  added: "success",
  changed: "flow",
  removed: "danger",
};

/** One change of a library draft: the component tag (or token name), how it changed, what it is. */
export function ChangeRow({ change }: { change: LibraryChange }) {
  const t = useT("common");
  return (
    <div className="cl-draftrow">
      <span className="v-mono cl-tag cl-tag--sm">
        {change.kind === "component" ? `<${change.tag}>` : change.name}
      </span>
      <Badge tone={TONES[change.change]}>{t(`libraries.change.${change.change}`)}</Badge>
      <span className="cl-upd__note">
        {change.kind === "component" ? change.name : t(`libraries.tokenType.${change.type}`)}
      </span>
    </div>
  );
}
