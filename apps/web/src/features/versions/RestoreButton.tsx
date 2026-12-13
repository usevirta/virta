import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { isApiError } from "../../app/api-client";
import { useApi } from "../../app/api-context";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Button, cx, Modal, HStack, Icon, List, Stack, Text, useToast } from "../../ui";

const accepted = z.object({ requestId: z.uuid() });
const outcome = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), safetyId: z.uuid() }),
  z.object({ status: z.enum(["pending", "failed"]) }),
]);

export function RestoreButton({
  path,
  name,
  onRestored,
  preview = false,
}: {
  path: string;
  name: string;
  onRestored: () => void;
  preview?: boolean;
}) {
  const t = useT(),
    message = useErrorMessage(),
    api = useApi(),
    toast = useToast();
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const request = useRef<string | null>(null);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const restore = async () => {
    setBusy(true);
    setError("");
    const url = path + "/restore";
    request.current ??= crypto.randomUUID();
    try {
      const { requestId } = await api.json("POST", url + "?requestId=" + request.current, accepted);
      while (active.current) {
        const result = await api.json("GET", url + "/" + requestId, outcome);
        if (result.status === "pending") {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          continue;
        }
        request.current = null;
        if (result.status === "failed") {
          setError(t("versions.failed"));
          return;
        }
        toast({ message: t("versions.success", { name }), icon: "history" });
        setOpen(false);
        onRestored();
        return;
      }
    } catch (e) {
      if (isApiError(e) && e.status >= 400 && e.status < 500 && e.status !== 429)
        request.current = null;
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        size="sm"
        variant={preview ? "primary" : "default"}
        onClick={() => {
          setError("");
          setOpen(true);
        }}
      >
        {preview ? t("versions.restoreThis") : t("versions.restore")}
      </Button>
      {open && (
        <Modal
          open
          title={t("versions.restoreTitle", { name })}
          onOpenChange={(v) => {
            if (!busy) setOpen(v);
          }}
          footer={
            <HStack>
              <Button disabled={busy} onClick={() => setOpen(false)}>
                {t("versions.cancel")}
              </Button>
              <Button disabled={busy} variant="primary" onClick={() => void restore()}>
                <Icon name="history" />
                {t("versions.restore")}
              </Button>
            </HStack>
          }
        >
          <Stack>
            <Text tone="muted">{t("versions.preserve")}</Text>
            <div className="version-scope">
              {(
                [
                  {
                    keep: false,
                    title: t("versions.restored"),
                    icon: <Icon name="checkCircle" />,
                    items: [
                      t("versions.boards"),
                      t("versions.pages"),
                      t("versions.tokens"),
                      t("versions.library"),
                    ],
                  },
                  {
                    keep: true,
                    title: t("versions.kept"),
                    icon: <Icon name="lock" />,
                    items: [
                      t("versions.comments"),
                      t("versions.pins"),
                      t("versions.members"),
                      t("versions.assets"),
                      t("versions.git"),
                    ],
                  },
                ] as const
              ).map(({ keep, title, icon, items }) => (
                <div key={title} className={cx("version-scope__col", keep && "is-keep")}>
                  <HStack className="version-scope__head">
                    {icon}
                    <Text variant="label">{title}</Text>
                  </HStack>
                  <List role="list" aria-label={title}>
                    {items.map((item) => (
                      <Text as="div" role="listitem" key={item}>
                        {item}
                      </Text>
                    ))}
                  </List>
                </div>
              ))}
            </div>
            <Text tone="muted" className="version-saved-first">
              <Icon name="check" />
              {t("versions.savedFirst")}
            </Text>
            {busy && <Text role="status">{t("versions.pending")}</Text>}
            {error && <Text role="alert">{error}</Text>}
          </Stack>
        </Modal>
      )}
    </>
  );
}
