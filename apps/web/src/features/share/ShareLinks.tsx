import { useEffect, useState } from "react";
import { z } from "zod";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import {
  Badge,
  Button,
  Checkbox,
  Field,
  Icon,
  Segmented,
  Select,
  Toggle,
  useToast,
} from "../../ui";
import "./share.css";

const Link = z.object({
  id: z.uuid(),
  permission: z.enum(["view", "comment"]),
  protected: z.boolean(),
  allowAnonymous: z.boolean(),
  prototype: z.boolean(),
  expiresAt: z.string().nullable(),
});
const Links = Link.array();
const Created = Link.extend({ token: z.string() });

export function ShareLinks({
  projectId,
  target,
}: {
  projectId: string;
  target: { boardId: string; frameId?: string } | null;
}) {
  const t = useT("common");
  const api = useApi();
  const path = "/projects/" + projectId + "/share-links";
  const { resource, setData } = useApiResource(path, Links);
  const message = useErrorMessage();
  const toast = useToast();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  const [creating, create] = useState(false);
  const [permission, setPermission] = useState<"view" | "comment">("view");
  const [opens, setOpens] = useState<"project" | "prototype">("project");
  const [allowAnonymous, allow] = useState(false);
  const [locked, lock] = useState(false);
  const [password, setPassword] = useState("");
  const [expiry, expire] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, fail] = useState("");
  const [urls, save] = useState<Record<string, string>>({});
  function reset() {
    create(false);
    setPassword("");
    lock(false);
    allow(false);
    expire("");
    setPermission("view");
    setOpens("project");
    fail("");
  }
  async function mutate(id?: string) {
    setBusy(true);
    fail("");
    try {
      if (id) {
        await api.send("DELETE", path + "/" + id);
        setData((rows) => rows.filter((row) => row.id !== id));
      } else {
        const { token, ...row } = await api.json("POST", path, Created, {
          permission,
          allowAnonymous: permission === "comment" && allowAnonymous,
          prototype: opens === "prototype" ? target : undefined,
          password: locked ? password : undefined,
          days: expiry ? Number(expiry) : undefined,
        });
        save((old) => ({ ...old, [row.id]: window.location.origin + "/s#" + token }));
        setData((rows) => [row, ...rows]);
        reset();
      }
    } catch (error) {
      fail(message(error));
    } finally {
      setBusy(false);
    }
  }
  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast({ message: t("links.copied"), icon: "check" });
    } catch {
      fail(t("links.copyFailed"));
    }
  }
  return (
    <section className="share__sec">
      <div className="sl-row">
        <h3 className="share__title">{t("links.title")}</h3>
        {!creating && (
          <Button
            size="sm"
            disabled={resource.status !== "ready" || busy}
            onClick={() => create(true)}
          >
            <Icon name="plus" />
            {t("links.new")}
          </Button>
        )}
      </div>
      <p className="share__hint">{t("links.scope")}</p>
      {creating && (
        <form
          className="sl-form"
          onSubmit={(e) => {
            e.preventDefault();
            void mutate();
          }}
        >
          <div className="sl-row">
            <span>{t("links.permission")}</span>
            <Segmented
              aria-label={t("links.permission")}
              value={permission}
              onValueChange={setPermission}
              options={[
                { value: "view", label: t("links.view") },
                { value: "comment", label: t("links.comment") },
              ]}
            />
          </div>
          {permission === "comment" && (
            <Checkbox checked={!allowAnonymous} onChange={(e) => allow(!e.target.checked)}>
              {t("links.require")}
            </Checkbox>
          )}
          {target && (
            <div className="sl-row">
              <span>{t("links.opens")}</span>
              <Segmented
                aria-label={t("links.opens")}
                value={opens}
                onValueChange={setOpens}
                options={[
                  { value: "project", label: t("links.project") },
                  { value: "prototype", label: t("links.prototype") },
                ]}
              />
            </div>
          )}
          <div className="sl-row">
            <span>{t("links.password")}</span>
            <Toggle
              label={t("links.password")}
              checked={locked}
              onChange={(e) => lock(e.target.checked)}
            />
            {locked && (
              <Field
                aria-label={t("links.password")}
                placeholder={t("links.minimum")}
                minLength={8}
                type="password"
                autoComplete="new-password"
                value={password}
                required
                maxLength={128}
                onChange={(e) => setPassword(e.target.value)}
              />
            )}
          </div>
          <div className="sl-row">
            <span>{t("links.expiry")}</span>
            <Select
              className="sl-expiry"
              aria-label={t("links.expiry")}
              value={expiry}
              onChange={(e) => expire(e.target.value)}
            >
              <option value="">{t("links.never")}</option>
              <option value="1">{t("links.day")}</option>
              {[7, 30].map((days) => (
                <option key={days} value={days}>
                  {t("links.days", { days })}
                </option>
              ))}
            </Select>
          </div>
          <div className="sl-row">
            <Button size="sm" type="button" disabled={busy} onClick={reset}>
              {t("actions.cancel")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              type="submit"
              disabled={busy || (locked && password.length < 8)}
            >
              <Icon name="link" />
              {t("links.create")}
            </Button>
          </div>
        </form>
      )}
      {resource.status === "error" && <p role="alert">{message(resource.error)}</p>}
      {failure && <p role="alert">{failure}</p>}
      {resource.status === "ready" &&
        (resource.data.length === 0 ? (
          !creating && <p className="v-muted share__hint">{t("links.empty")}</p>
        ) : (
          <ul className="share__people">
            {resource.data.map((row) => {
              const url = urls[row.id];
              const expired = row.expiresAt !== null && Date.parse(row.expiresAt) <= now;
              return (
                <li className="share__row" key={row.id}>
                  <Icon name={row.protected ? "lock" : "link"} />
                  <div className="share__who">
                    {url ? (
                      <Field
                        readOnly
                        aria-label={t("links.once")}
                        value={url}
                        onFocus={(e) => e.target.select()}
                      />
                    ) : (
                      <div className="v-mono v-ellipsis">{row.id}</div>
                    )}
                    {url && <p className="v-micro">{t("links.once")}</p>}
                    <div className="sl-meta">
                      {row.permission === "comment" ? (
                        <Badge tone="accent">{t("links.commentProject")}</Badge>
                      ) : (
                        <Badge>{t("links.viewProject")}</Badge>
                      )}
                      {row.prototype && <Badge>{t("links.startsPrototype")}</Badge>}
                      {row.protected && <Badge>{t("links.password")}</Badge>}
                      <Badge>
                        <Icon name="clock" />
                        {expired
                          ? t("links.expired")
                          : row.expiresAt
                            ? new Date(row.expiresAt).toLocaleDateString()
                            : t("links.never")}
                      </Badge>
                    </div>
                  </div>
                  {url && (
                    <Button size="sm" disabled={expired} onClick={() => void copy(url)}>
                      {t("links.copy")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void mutate(row.id)}
                  >
                    {t("links.revoke")}
                  </Button>
                </li>
              );
            })}
          </ul>
        ))}
    </section>
  );
}
