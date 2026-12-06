import { useT } from "../../i18n/hooks";
import { Badge, GroupRow, Icon, Table } from "../../ui";
import type { ImportIssue, PlanEntry, PlanStatus } from "@virta/tokens";

/** Most rows of the preview table; the rest is summarized, so a huge file cannot freeze the dialog. */
const MAX_ROWS = 200;
const MAX_ISSUES = 50;

const TONES: Record<PlanStatus, "success" | "accent" | "warning" | undefined> = {
  added: "success",
  changed: "accent",
  skipped: "warning",
  unchanged: undefined,
};

const STATUSES: readonly PlanStatus[] = ["added", "changed", "unchanged", "skipped"];

/** What the import would do: counts per outcome and one row per imported variable. */
export function ImportPreview({ entries }: { entries: readonly PlanEntry[] }) {
  const t = useT("tokens");
  const rows = entries.filter((entry) => entry.variable !== undefined).slice(0, MAX_ROWS);
  const hidden = entries.length - rows.length;
  const collections = [...new Set(rows.map((row) => row.collection))];
  return (
    <div className="tk-imp__preview">
      <div className="tk-imp__counts" aria-label={t("import.summary")}>
        {STATUSES.map((status) => {
          const count = entries.filter((entry) => entry.status === status).length;
          return count === 0 ? null : (
            <Badge key={status} tone={TONES[status]}>
              {t(`import.counts.${status}`, { n: count })}
            </Badge>
          );
        })}
      </div>
      <div className="tk-imp__table v-scroll">
        <Table aria-label={t("import.preview")}>
          <thead>
            <tr>
              <th scope="col">{t("columns.name")}</th>
              <th scope="col">{t("import.status")}</th>
            </tr>
          </thead>
          <tbody>
            {collections.map((collection) => [
              <GroupRow key={`group:${collection}`} span={2}>
                {collection}
              </GroupRow>,
              ...rows
                .filter((row) => row.collection === collection)
                .map((row) => (
                  <tr key={`${collection}/${row.variable}`}>
                    <td className="v-mono">{row.variable}</td>
                    <td>
                      <Badge tone={TONES[row.status]}>{t(`import.status_${row.status}`)}</Badge>
                      {row.reason ? (
                        <span className="v-micro tk-imp__reason">
                          {t(`import.reason.${row.reason}`)}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                )),
            ])}
          </tbody>
        </Table>
        {hidden > 0 ? (
          <p className="v-micro tk-imp__more">{t("import.more", { n: hidden })}</p>
        ) : null}
      </div>
    </div>
  );
}

/** Warnings and errors reported while reading the file, with where they were found. */
export function ImportIssues({ issues }: { issues: readonly ImportIssue[] }) {
  const t = useT("tokens");
  if (issues.length === 0) return null;
  const shown = issues.slice(0, MAX_ISSUES);
  return (
    <section className="tk-imp__issues" aria-label={t("import.issues")}>
      <div className="v-label">{t("import.issues")}</div>
      <ul>
        {shown.map((entry, index) => (
          <li key={index} data-severity={entry.severity}>
            <Icon name={entry.severity === "error" ? "error" : "warning"} size="sm" />
            <span>{t(`import.issue.${entry.code}`)}</span>
            {entry.path || entry.detail ? (
              <span className="v-mono v-micro">
                {[entry.path, entry.detail].filter(Boolean).join(" · ")}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {issues.length > shown.length ? (
        <p className="v-micro">{t("import.more", { n: issues.length - shown.length })}</p>
      ) : null}
    </section>
  );
}
