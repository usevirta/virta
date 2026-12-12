import { CommentSettings, type CommentSettingsPatch } from "@virta/schema/comment-settings";
import { useState } from "react";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useT } from "../../i18n/hooks";
import { Button, Segmented, Select, Toggle } from "../../ui";

const path = "/me/notification-settings";
export function NotificationSettings() {
  const t = useT();
  const api = useApi();
  const { resource, setData, reload } = useApiResource(path, CommentSettings);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  async function save(patch: CommentSettingsPatch) {
    setSaving(true);
    setFailed(false);
    try {
      const updated = await api.json("PATCH", path, CommentSettings, patch);
      setData(() => updated);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  if (resource.status === "loading") return <p role="status">{t("accountAlerts.loading")}</p>;
  if (resource.status === "error")
    return (
      <div role="alert">
        {t("accountAlerts.loadError")} <Button onClick={reload}>{t("accountAlerts.retry")}</Button>
      </div>
    );
  const settings = resource.data;
  const rows = [
    {
      label: t("accountAlerts.mentions"),
      detail: t("accountAlerts.mentionsDetail"),
      app: "mentionApp",
      email: "mentionEmail",
    },
    {
      label: t("accountAlerts.replies"),
      detail: t("accountAlerts.repliesDetail"),
      app: "replyApp",
      email: "replyEmail",
    },
  ] as const;
  return (
    <>
      <section className="pref-row pref-row--col">
        <div className="pref-row__text">
          <h3 className="v-title">{t("accountAlerts.title")}</h3>
          <p className="v-muted">{t("accountAlerts.description")}</p>
        </div>
        <table className="pref-notifications">
          <thead>
            <tr>
              <th />
              <th scope="col">{t("accountAlerts.inApp")}</th>
              <th scope="col">{t("accountAlerts.email")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.app}>
                <th scope="row">
                  {row.label}
                  <div className="v-micro">{row.detail}</div>
                </th>
                {[row.app, row.email].map((key) => (
                  <td key={key}>
                    <Toggle
                      label={t("accountAlerts.switchLabel", {
                        event: row.label,
                        channel:
                          key === row.app ? t("accountAlerts.inApp") : t("accountAlerts.email"),
                      })}
                      checked={settings[key]}
                      disabled={saving}
                      onChange={(event) => void save({ [key]: event.target.checked })}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="pref-row pref-row--col">
        <div className="pref-row__text">
          <h3 className="v-title">{t("accountAlerts.digest")}</h3>
          <p className="v-muted">{t("accountAlerts.digestDetail")}</p>
        </div>
        <div className="pref-digest">
          <Segmented
            aria-label={t("accountAlerts.digest")}
            disabled={saving}
            value={settings.digest}
            options={[
              { value: "off", label: t("accountAlerts.off") },
              { value: "daily", label: t("accountAlerts.daily") },
              { value: "hourly", label: t("accountAlerts.hourly") },
            ]}
            onValueChange={(digest) => void save({ digest })}
          />
          <label>
            {t("accountAlerts.sendAt")}{" "}
            <Select
              disabled={saving || settings.digest !== "daily"}
              value={settings.hour}
              onChange={(event) =>
                void save({ hour: CommentSettings.shape.hour.parse(Number(event.target.value)) })
              }
            >
              {[7, 8, 9, 12, 18].map((hour) => (
                <option key={hour} value={hour}>
                  {t("accountAlerts.hour", { hour: String(hour).padStart(2, "0") })}
                </option>
              ))}
            </Select>
          </label>
        </div>
      </section>
      {failed && <p role="alert">{t("accountAlerts.saveError")}</p>}
    </>
  );
}
