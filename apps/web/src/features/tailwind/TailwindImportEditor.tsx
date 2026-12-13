import { ImportId, transact, type ProjectDocAccessor } from "@virta/schema";
import { activateTailwind, readImports, removeImport, setImportEnabled } from "@virta/schema/ops";
import { generateTailwindTheme, readTokenSet } from "@virta/tokens";
import { useState } from "react";
import { dependencies } from "../../../package.json";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { Badge, Button, Icon, Text, Textarea, Toggle } from "../../ui";
import { useTailwindCss } from "./useTailwindCss";

const key = ImportId.parse("tailwindcss4");
export function TailwindImportEditor({
  project,
  editable,
}: {
  project: ProjectDocAccessor;
  editable: boolean;
}) {
  const t = useT("common");
  const stored =
    useYValue(
      project.imports.y,
      () =>
        readImports(project).flatMap(({ id, entry }) =>
          entry.kind === "tailwind" ? [{ id, ...entry }] : [],
        ),
      (a, b) => JSON.stringify(a) === JSON.stringify(b),
    ) ?? [];
  const [draft, setDraft] = useState<string>();
  const [disabledIds, setDisabledIds] = useState<ImportId[]>();
  const entries = stored.filter((entry) => entry.enabled !== false);
  const enabled = entries.length > 0;
  const previous = stored.filter((entry) => disabledIds?.includes(entry.id));
  const visible = enabled ? entries : previous.length ? previous : stored;
  const config = visible.length ? visible.map((e) => e.css).join("\n") : "@theme {\n}\n";
  const css = enabled ? config : (draft ?? config);
  const result = useTailwindCss(project);
  const write = (value: string) => {
    const id = visible[0]?.id ?? key;
    const config = {
      kind: "tailwind" as const,
      version: visible[0]?.version ?? dependencies.tailwindcss,
      css: value,
    };
    if (enabled) project.imports.set(id, config, "user");
    else activateTailwind(project, id, config);
    for (const extra of visible.slice(1)) removeImport(project, extra.id);
  };
  const update = (value: string) => {
    if (enabled) transact(project.doc, "user", () => write(value));
    else setDraft(value);
  };
  return (
    <>
      <div className="imp__head">
        <h3 className="v-h2">{t("imports.tailwind.title")}</h3>
        <p className="v-muted">{t("imports.tailwind.body")}</p>
      </div>
      <div className="imp-card">
        <div className="imp-card__row">
          <div>
            <div className="v-title">{t("imports.tailwind.enable")}</div>
            <Text as="div" variant="micro">
              {t("imports.tailwind.hint")}
            </Text>
          </div>
          <div className="imp-switch">
            <Badge>{dependencies.tailwindcss}</Badge>
            <Toggle
              label={t("imports.tailwind.enable")}
              disabled={!editable}
              checked={enabled}
              onChange={(event) => {
                transact(project.doc, "user", () => {
                  const checked = event.target.checked;
                  if (checked && (draft !== undefined || !visible.length)) write(css);
                  else {
                    for (const entry of visible) setImportEnabled(project, entry.id, checked);
                  }
                  setDisabledIds(checked ? undefined : entries.map((entry) => entry.id));
                  setDraft(undefined);
                });
              }}
            />
          </div>
        </div>
      </div>
      <div className="v-section__head imp-section-head">
        {t("imports.tailwind.config")}
        <span className="v-section__actions">
          <Button
            variant="ghost"
            size="sm"
            disabled={!editable}
            onClick={() => {
              const theme = generateTailwindTheme(readTokenSet(project).tokens).css;
              if (theme && !css.includes(theme)) update(css.trimEnd() + "\n" + theme);
            }}
          >
            <Icon name="token" />
            {t("imports.tailwind.tokens")}
          </Button>
        </span>
      </div>
      <Textarea
        className="v-mono imp-tailwind"
        rows={9}
        spellCheck={false}
        aria-label={t("imports.tailwind.config")}
        value={css}
        disabled={!editable}
        onChange={(event) => update(event.target.value)}
      />
      <div className="imp-addrow">
        <Text variant="micro" role="status">
          {!enabled
            ? t("imports.tailwind.disabled")
            : result.error
              ? t("imports.tailwind.error", { detail: result.error })
              : result.css
                ? t("imports.tailwind.compiled", { size: new Blob([result.css]).size })
                : t("imports.tailwind.pending")}
        </Text>
        <span className="imp-spacer" />
        <Button disabled={!enabled} onClick={result.compile}>
          <Icon name="replay" />
          {t("imports.tailwind.compile")}
        </Button>
      </div>
      {result.warnings.map((plugin) => (
        <Text key={plugin} role="status" variant="micro">
          {t("imports.tailwind.warning", { plugin })}
        </Text>
      ))}
    </>
  );
}
