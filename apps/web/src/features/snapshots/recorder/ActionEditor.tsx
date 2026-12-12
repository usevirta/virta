import { isKnownAction, type Action } from "@virta/schema";
import { useT } from "../../../i18n/hooks";
import { Input, Text } from "../../../ui";

export function ActionEditor({
  action,
  change,
}: {
  action: Action;
  change?: (action: Action) => void;
}) {
  const t = useT("common");
  if (!isKnownAction(action)) return <Text>{t("recorder.unknown", { kind: action.t })}</Text>;
  const target = "target" in action ? action.target : undefined;
  const detail =
    target?.fallback?.name ||
    target?.fallback?.text ||
    (target && "vid" in target ? target.vid : target?.fallback?.css);
  const value =
    action.t === "select"
      ? action.values.join(", ")
      : action.t === "press"
        ? action.key
        : action.t === "setValue"
          ? action.value
          : undefined;
  return (
    <>
      <Text variant="label">
        {action.t === "check" && !action.checked
          ? t("recorder.uncheck")
          : t(`recorder.action.${action.t}`)}
      </Text>
      {value && (
        <Text variant="mono" ellipsis>
          {value}
        </Text>
      )}
      {detail && (
        <Text variant="mono" tone="muted" ellipsis>
          {detail}
        </Text>
      )}
      {action.t === "type" && (
        <Input
          size="sm"
          aria-label={t("recorder.text")}
          value={action.text}
          disabled={!change}
          onChange={(e) => change?.({ ...action, text: e.target.value })}
        />
      )}
      {action.t === "wait" && action.ms !== undefined && (
        <Input
          size="sm"
          type="number"
          min={0}
          aria-label={t("recorder.milliseconds")}
          value={action.ms}
          disabled={!change}
          onChange={(e) => {
            if (e.target.validity.valid) change?.({ ...action, ms: Number(e.target.value) });
          }}
        />
      )}
      {action.t === "forceState" && <Text variant="mono">{action.states.join(", ")}</Text>}
    </>
  );
}
