import { useRef, useState, type FormEvent } from "react";
import { z } from "zod";
import { isApiError, type ApiErrorCode } from "../../app/api-client";
import { useApi } from "../../app/api-context";
import { useT } from "../../i18n/hooks";
import { Button, Input, Prop } from "../../ui";

const FILE_FIELD = "file";
const TOKEN_FIELD = "token";
const FigmaPayload = z.looseObject({});

type Props = {
  projectId: string;
  onPreview: (payload: Record<string, unknown> | null) => void;
};

export function FigmaUrlSource({ projectId, onPreview }: Props) {
  const t = useT("tokens");
  const errors = useT("errors");
  const api = useApi();
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiErrorCode | null>(null);

  async function load(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const token = event.currentTarget.elements.namedItem(TOKEN_FIELD) as HTMLInputElement;
    token.value = "";
    setError(null);
    onPreview(null);
    setBusy(true);
    try {
      const result = await api.json(
        "POST",
        `/projects/${projectId}/figma/variables`,
        FigmaPayload,
        {
          file: fields.get(FILE_FIELD),
          token: fields.get(TOKEN_FIELD),
        },
      );
      if (form.current) onPreview(result);
    } catch (cause) {
      setError(isApiError(cause) ? cause.code : "internal");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="tk-imp"
      ref={form}
      onSubmit={(event) => void load(event)}
      onChange={() => {
        onPreview(null);
        setError(null);
      }}
    >
      <Prop htmlFor="tk-figma-file" label={t("import.figma.fileKey")}>
        <Input id="tk-figma-file" name={FILE_FIELD} required disabled={busy} spellCheck={false} />
      </Prop>
      <Prop htmlFor="tk-figma-token" label={t("import.figma.token")}>
        <Input
          id="tk-figma-token"
          name={TOKEN_FIELD}
          type="password"
          autoComplete="off"
          required
          disabled={busy}
        />
      </Prop>
      <Button type="submit" disabled={busy}>
        {t(busy ? "import.figma.loading" : "import.figma.load")}
      </Button>
      {error && (
        <div role="alert" className="tk-alert">
          {errors(error)}
        </div>
      )}
    </form>
  );
}
