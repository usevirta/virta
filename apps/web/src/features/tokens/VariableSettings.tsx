import { VariableScope, type Collection, type Variable } from "@virta/schema";
import {
  deleteVariable,
  setCssName,
  setDescription,
  setHiddenFromPublishing,
  setScopes,
} from "@virta/tokens";
import { useT } from "../../i18n/hooks";
import { Button, Checkbox, Icon, Input, Popover, Prop, Textarea, Toggle } from "../../ui";
import { useEditor } from "./editor-context";

type Props = { collection: Collection; variable: Variable };

/** Popover with the less frequent properties of a variable: scopes, description, CSS name, delete. */
export function VariableSettings({ collection, variable }: Props) {
  const t = useT("tokens");
  const { project, readOnly, run } = useEditor();
  const scopes = variable.scopes ?? [];
  const id = `tk-${variable.id}`;

  const edit = (op: () => void) => {
    run(op);
  };

  const remove = (force: boolean) => {
    run(
      () => {
        deleteVariable(project, collection.id, variable.id, "user", { force });
      },
      {
        onDependents: () => ({
          name: variable.name,
          force: () => {
            remove(true);
          },
        }),
      },
    );
  };

  return (
    <Popover
      title={t("settings.title", { name: variable.name })}
      pad
      placement="bottom-end"
      className="tk-settings"
      trigger={
        <Button
          icon
          variant="ghost"
          size="sm"
          aria-label={t("settings.open", { name: variable.name })}
        >
          <Icon name="sliders" />
        </Button>
      }
    >
      <fieldset className="tk-settings__scopes" disabled={readOnly}>
        <legend className="v-label">{t("settings.scopes")}</legend>
        <p className="v-micro v-muted">{t("settings.scopesHint")}</p>
        <div className="tk-settings__grid">
          {VariableScope.options.map((scope) => (
            <Checkbox
              key={scope}
              checked={scopes.includes(scope)}
              onChange={(event) => {
                const next = event.target.checked
                  ? [...scopes, scope]
                  : scopes.filter((existing) => existing !== scope);
                edit(() => {
                  setScopes(project, collection.id, variable.id, next, "user");
                });
              }}
            >
              {t(`scopes.${scope}`)}
            </Checkbox>
          ))}
        </div>
      </fieldset>
      <Prop label={t("settings.description")} htmlFor={`${id}-description`}>
        <Textarea
          id={`${id}-description`}
          key={variable.description ?? ""}
          defaultValue={variable.description ?? ""}
          readOnly={readOnly}
          rows={3}
          onBlur={(event) => {
            if (event.target.value === (variable.description ?? "")) return;
            edit(() => {
              setDescription(project, collection.id, variable.id, event.target.value, "user");
            });
          }}
        />
      </Prop>
      <Prop label={t("settings.cssName")} htmlFor={`${id}-css`}>
        <Input
          id={`${id}-css`}
          key={variable.cssName ?? ""}
          className="v-mono"
          size="sm"
          defaultValue={variable.cssName ?? ""}
          placeholder={t("settings.cssNamePlaceholder")}
          readOnly={readOnly}
          spellCheck={false}
          onBlur={(event) => {
            if (event.target.value === (variable.cssName ?? "")) return;
            edit(() => {
              setCssName(project, collection.id, variable.id, event.target.value, "user");
            });
          }}
        />
      </Prop>
      <Prop label={t("settings.hidden")}>
        <Toggle
          label={t("settings.hidden")}
          checked={variable.hiddenFromPublishing === true}
          disabled={readOnly}
          onChange={(event) => {
            edit(() => {
              setHiddenFromPublishing(
                project,
                collection.id,
                variable.id,
                event.target.checked,
                "user",
              );
            });
          }}
        />
      </Prop>
      {readOnly ? null : (
        <Button
          variant="danger"
          size="sm"
          onClick={() => {
            remove(false);
          }}
        >
          <Icon name="trash" />
          {t("settings.delete")}
        </Button>
      )}
    </Popover>
  );
}
