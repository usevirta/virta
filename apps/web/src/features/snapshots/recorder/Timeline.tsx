import { Vid, type Action } from "@virta/schema";
import { useState } from "react";
import { useT } from "../../../i18n/hooks";
import { Badge, Button, HStack, Icon, Input, Stack, Text } from "../../../ui";
import { ActionEditor } from "./ActionEditor";

export function Timeline({
  actions,
  onChange,
}: {
  actions: Action[];
  onChange?: (actions: Action[]) => void;
}) {
  const t = useT("common");
  const [target, setTarget] = useState("");
  const vid = Vid.safeParse(target);
  const move = (from: number, to: number) => {
    const next = actions.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    onChange?.(next);
  };
  return (
    <Stack>
      <ol className="recorder-steps">
        {actions.map((action, index) => (
          <li key={index}>
            <Badge className="recorder-step-number">{index + 1}</Badge>
            <Stack className="recorder-step-content">
              <ActionEditor
                action={action}
                change={
                  onChange && ((next) => onChange(actions.map((a, i) => (i === index ? next : a))))
                }
              />
            </Stack>
            {onChange && (
              <HStack className="recorder-step-controls">
                <Button
                  size="sm"
                  variant="ghost"
                  icon
                  aria-label={t("recorder.up")}
                  disabled={!index}
                  onClick={() => move(index, index - 1)}
                >
                  <Icon name="arrowUp" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon
                  aria-label={t("recorder.down")}
                  disabled={index === actions.length - 1}
                  onClick={() => move(index, index + 1)}
                >
                  <Icon name="arrowDown" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon
                  aria-label={t("recorder.remove")}
                  onClick={() => onChange(actions.filter((_, i) => i !== index))}
                >
                  <Icon name="trash" />
                </Button>
              </HStack>
            )}
          </li>
        ))}
      </ol>
      {!actions.length && <Text tone="muted">{t("recorder.empty")}</Text>}
      <Stack>
        <Input
          size="sm"
          aria-label={t("recorder.target")}
          placeholder={t("recorder.target")}
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        />
        <HStack className="recorder-insert">
          <Button
            size="sm"
            variant="ghost"
            disabled={!onChange}
            onClick={() => onChange?.([...actions, { t: "wait", ms: 500 }])}
          >
            <Icon name="wait" />
            {t("recorder.addWait")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!onChange || !vid.success}
            onClick={() => {
              if (onChange && vid.success)
                onChange([
                  ...actions,
                  { t: "forceState", target: { vid: vid.data }, states: ["hover"] },
                ]);
            }}
          >
            <Icon name="hover" />
            {t("recorder.forceHover")}
          </Button>
        </HStack>
      </Stack>
    </Stack>
  );
}
