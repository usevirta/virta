import { useRef, useState } from "react";
import { useApi } from "../../app/api-context";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Button, Input, Modal, Stack, Textarea, Text } from "../../ui";

export type VersionFields = { id: string; name: string | null; description: string | null };
export function SaveVersionDialog({
  path,
  version,
  onClose,
  onSaved,
}: {
  path: string;
  version?: VersionFields;
  onClose: () => void;
  onSaved: () => void;
}) {
  const api = useApi(),
    t = useT(),
    message = useErrorMessage();
  const [name, setName] = useState(version?.name ?? ""),
    [description, setDescription] = useState(version?.description ?? "");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const focus = useRef<HTMLInputElement>(null);
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await api.send(version ? "PATCH" : "POST", version ? path + "/" + version.id : path, {
        name: name.trim(),
        description: description.trim(),
      });
      onSaved();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      initialFocus={focus}
      title={version ? t("versions.rename") : t("versions.save")}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && name.trim()) void save();
        }}
      >
        <Stack>
          <label>
            {t("versions.name")}
            <Input
              ref={focus}
              required
              maxLength={160}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label>
            {t("versions.description")}
            <Textarea
              maxLength={4000}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          {error && <Text role="alert">{error}</Text>}
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
            {t("versions.save")}
          </Button>
        </Stack>
      </form>
    </Modal>
  );
}
