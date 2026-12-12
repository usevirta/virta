import { useId, useRef, useState } from "react";
import { isApiError } from "../../app/api-client";
import { useApi } from "../../app/api-context";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Button, Icon, Modal, Prop, Text, Textarea, useToast } from "../../ui";
import { ChangeRow } from "./ChangeRow";
import {
  CHANGELOG_MAX,
  librariesApi,
  type Library,
  type LibraryChange,
  type LibraryVersion,
} from "./libraries-api";

type Props = {
  library: Library;
  /** The draft's changes since the latest version, as shown in the manager. */
  changes: LibraryChange[];
  /** Number of the latest version; null before the first publish. */
  base: number | null;
  onPublished: (version: LibraryVersion) => void;
  onClose: () => void;
};

/**
 * Publishes the library draft (07 · Global library, M5-11): the next version number, a changelog
 * prefilled with the included changes, and the list of components and tokens it ships. Projects
 * keep their pinned version until they accept the update.
 */
export function PublishDialog({ library, changes, base, onPublished, onClose }: Props) {
  const t = useT("common");
  const api = useApi();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const formId = useId();
  const changelogId = useId();
  const errorId = useId();
  const changelogRef = useRef<HTMLTextAreaElement>(null);
  const describe = (change: LibraryChange) =>
    `${change.kind === "component" ? change.tag : change.name}: ${t(`libraries.change.${change.change}`).toLowerCase()}`;
  const [changelog, setChangelog] = useState(() => changes.map(describe).join("\n"));
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const next = (base ?? 0) + 1;

  const publish = async () => {
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      const version = await librariesApi(api).publish(library.id, changelog.trim());
      toast({
        message: t("libraries.publish.done", { name: library.name, version: version.number }),
        icon: "check",
      });
      onPublished(version);
    } catch (failure) {
      setError(
        isApiError(failure) && failure.code === "conflict"
          ? t("libraries.publish.nothing")
          : errorMessage(failure),
      );
      setSending(false);
    }
  };

  return (
    <Modal
      open
      size="md"
      initialFocus={changelogRef}
      title={t("libraries.publish.title", { name: library.name })}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      footer={
        <>
          <Button onClick={onClose}>{t("actions.cancel")}</Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            aria-disabled={sending || undefined}
          >
            {t("libraries.publish.submit")}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="cl-form"
        onSubmit={(event) => {
          event.preventDefault();
          void publish();
        }}
        noValidate
      >
        <Prop label={t("libraries.publish.next")}>
          <span className="v-mono cl-nextv">{`v${next}`}</span>
        </Prop>
        <Prop
          label={t("libraries.publish.changelog")}
          htmlFor={changelogId}
          className="cl-prop--top"
        >
          <Textarea
            ref={changelogRef}
            id={changelogId}
            rows={4}
            value={changelog}
            maxLength={CHANGELOG_MAX}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => {
              setChangelog(event.target.value);
            }}
          />
        </Prop>
        <div className="v-label cl-mt">{t("libraries.publish.included")}</div>
        <div className="cl-draftlist">
          {changes.map((change) => (
            <ChangeRow key={`${change.kind}:${change.id}`} change={change} />
          ))}
        </div>
        <Text variant="micro" className="cl-mt">
          {t("libraries.publish.note")}
        </Text>
        <div id={errorId} role="alert">
          {error ? (
            <p className="cl-form__error">
              <Icon name="warning" />
              <span>{error}</span>
            </p>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}
