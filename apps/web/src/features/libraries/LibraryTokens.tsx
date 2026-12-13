import { indexVariables, isSafeColor, resolveValue } from "@virta/tokens";
import { useMemo } from "react";
import { useT } from "../../i18n/hooks";
import { EmptyState, Swatch, Table } from "../../ui";
import { resolved, sortedStyles } from "../tokens/styles/style-model";
import { sortedVariables } from "../tokens/token-model";
import { useTokenSet } from "../tokens/use-token-set";
import type { ProjectDocAccessor, TokenSet, VariableValue, VarId } from "@virta/schema";

function Value({ value, color }: { value: VariableValue | undefined; color: boolean }) {
  return (
    <span className="cl-value v-mono">
      {color && typeof value === "string" && isSafeColor(value) && <Swatch color={value} />}
      {value === undefined ? "—" : value === "" ? '""' : String(value)}
    </span>
  );
}

/** Draft changes use the same composite keys as the checkpoint diff. */
export function useTokenValues(tokens: TokenSet) {
  const t = useT("tokens");
  return useMemo(() => {
    const index = indexVariables(tokens);
    const values = new Map<string, React.ReactNode>();
    const cache = new Map<VarId, VariableValue | undefined>();
    for (const { collection, variable } of index.values()) {
      values.set(
        `variable:${collection.id}:${variable.id}`,
        <Value
          value={resolveValue(index, variable.id, {}, cache)}
          color={variable.type === "color"}
        />,
      );
    }
    const styles = [];
    for (const style of sortedStyles(tokens.textStyles)) {
      const value = `${resolved(index, style.fontFamily, "—")} · ${resolved(index, style.fontSize, 0)}px · ${resolved(index, style.fontWeight, 400)}`;
      styles.push({ key: `textStyle:${style.id}`, name: style.name, value, type: t("tabs.text") });
    }
    for (const style of sortedStyles(tokens.effectStyles)) {
      const value = style.effects
        .map((effect) => t(`styles.effects.types.${effect.type}`))
        .join(", ");
      styles.push({
        key: `effectStyle:${style.id}`,
        name: style.name,
        value,
        type: t("tabs.effects"),
      });
    }
    for (const style of sortedStyles(tokens.gridStyles)) {
      const value = `${t("styles.grid.columns")} ${style.columns} · ${t("styles.grid.gutter")} ${resolved(index, style.gutter, 0)}px`;
      styles.push({ key: `gridStyle:${style.id}`, name: style.name, value, type: t("tabs.grid") });
    }
    for (const style of styles) values.set(style.key, style.value);
    return { values, styles, index };
  }, [tokens, t]);
}

export function LibraryTokens({ project }: { project: ProjectDocAccessor }) {
  const t = useT("common");
  const tokens = useTokenSet(project);
  const { styles, index } = useTokenValues(tokens);
  if (!styles.length && !index.size)
    return <EmptyState icon="token" title={t("libraries.tokens.empty")} />;
  return (
    <div className="cl-tokens">
      {Object.values(tokens.collections).map((collection) => {
        const variables = sortedVariables(collection);
        if (!variables.length) return null;
        const modes = collection.modes.map((mode) => ({
          ...mode,
          cache: new Map<VarId, VariableValue | undefined>(),
        }));
        return (
          <section key={collection.id}>
            <h3 className="v-title">{collection.name}</h3>
            <div className="cl-scroll">
              <Table className="cl-table" aria-label={collection.name}>
                <thead>
                  <tr>
                    <th scope="col">{t("libraries.tokenType.variable")}</th>
                    {modes.map((mode) => (
                      <th key={mode.id} scope="col">
                        {mode.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {variables.map((variable) => (
                    <tr key={variable.id}>
                      <td>{variable.name}</td>
                      {modes.map((mode) => (
                        <td key={mode.id}>
                          <Value
                            value={resolveValue(
                              index,
                              variable.id,
                              { [collection.id]: mode.id },
                              mode.cache,
                            )}
                            color={variable.type === "color"}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          </section>
        );
      })}
      {styles.length > 0 && (
        <section>
          <h3 className="v-title">{t("libraries.tokens.styles")}</h3>
          <div className="cl-scroll">
            <Table className="cl-table" aria-label={t("libraries.tokens.styles")}>
              <thead>
                <tr>
                  <th scope="col">{t("components.editor.props.name")}</th>
                  <th scope="col">{t("components.editor.props.type")}</th>
                  <th scope="col">{t("libraries.tokens.value")}</th>
                </tr>
              </thead>
              <tbody>
                {styles.map((style) => (
                  <tr key={style.key}>
                    <td>{style.name}</td>
                    <td>{style.type}</td>
                    <td>{style.value}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        </section>
      )}
    </div>
  );
}
