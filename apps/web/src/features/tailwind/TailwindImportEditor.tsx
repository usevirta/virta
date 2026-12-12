import { ImportId, transact, type ProjectDocAccessor } from "@virta/schema";
import { readImports, removeImport, setWriteTailwind } from "@virta/schema/ops";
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
  const entries =
    useYValue(
      project.imports.y,
      () =>
        readImports(project).flatMap(({ id, entry }) =>
          entry.kind === "tailwind" ? [{ id, css: entry.css }] : [],
        ),
      (a, b) => JSON.stringify(a) === JSON.stringify(b),
    ) ?? [];
  const [draft, setDraft] = useState("@theme {\n}\n");
  const enabled = entries.length > 0;
  const css = enabled ? entries.map((e) => e.css).join("\n") : draft;
  const result = useTailwindCss(project);
  const write = (value: string) => {
    project.imports.set(
      entries[0]?.id ?? key,
      { kind: "tailwind", version: dependencies.tailwindcss, css: value },
      "user",
    );
    for (const extra of entries.slice(1)) removeImport(project, extra.id);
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
            <Text variant="micro">{t("imports.tailwind.hint")}</Text>
          </div>
          <div className="imp-switch">
            <Badge>{dependencies.tailwindcss}</Badge>
            <Toggle
              label={t("imports.tailwind.enable")}
              disabled={!editable}
              checked={enabled}
              onChange={(event) => {
                transact(project.doc, "user", () => {
                  if (event.target.checked) {
                    write(draft);
                    setWriteTailwind(project, true);
                  } else {
                    setDraft(css);
                    for (const entry of entries) removeImport(project, entry.id);
                  }
                });
              }}
            />
          </div>
        </div>
      </div>
      <div className="imp-card__row">
        <Text variant="micro">{t("imports.tailwind.config")}</Text>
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
