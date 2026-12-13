import { CommentBody } from "@virta/schema";
import { useId, useRef, useState } from "react";
import { z } from "zod";
import { initialsOf } from "../../app/layout/initials";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { AssetPickerButton } from "../../panels/left/assets/AssetPicker";
import { Avatar, Button, Icon, Input, Textarea } from "../../ui";
import {
  deserialize,
  edit,
  format,
  plain,
  replace,
  serialize,
  textRun,
  type Person,
  type Run,
  type Range,
} from "./body";
import { CommentContent } from "./CommentContent";

type Props = {
  selfName?: string;
  initial?: CommentBody;
  people: Person[];
  name: (id: string) => string;
  onSend: (body: CommentBody) => Promise<void>;
  cancel?: () => void;
  reply?: boolean;
};
const link = z.url({ protocol: /^https?$/ }).max(2048);

export function CommentComposer({ selfName, initial, people, name, onSend, cancel, reply }: Props) {
  const t = useT(),
    errorMessage = useErrorMessage();
  const input = useRef<HTMLTextAreaElement>(null);
  const [runs, setRuns] = useState<Run[]>(() =>
    initial ? deserialize(initial, name, t("thread.image")) : [],
  );
  const [range, setRange] = useState<Range>({ start: 0, end: 0 });
  const [index, setIndex] = useState(0);
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const value = plain(runs);
  const listId = useId();
  const query =
    range.start === range.end
      ? /(?:^|\s)@([^\s@]*)$/u.exec(value.slice(0, range.start))?.[1]
      : undefined;
  const choices =
    query === undefined
      ? []
      : people
          .filter((p) => p.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
          .slice(0, 6);
  const current = index % Math.max(1, choices.length);
  const valid = CommentBody.safeParse({ nodes: runs.map((r) => r.node) }).success;
  const label = initial ? t("thread.edit") : reply ? t("thread.reply") : t("thread.add");
  const invalid = errorMessage("validation");
  const marks = ["bold", "italic", "code", "link"] as const;
  const labels = {
    bold: t("thread.bold"),
    italic: t("thread.italic"),
    code: t("thread.code"),
    link: t("thread.link"),
  };
  function select(next: Range) {
    setRange(next);
    setIndex(0);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(next.start, next.end);
    });
  }
  function insert(run: Run, start = range.start) {
    const end = start + run.label.length + 1;
    setRuns(replace(runs, { start, end: range.end }, [run, textRun(" ")]));
    select({ start: end, end });
  }
  function mention(p: Person) {
    insert(
      { label: "@" + p.name, node: { type: "mention", userId: p.id } },
      range.start - (query?.length ?? 0) - 1,
    );
  }
  async function send() {
    if (!valid || busy || url !== null) return;
    setBusy(true);
    setError("");
    try {
      await onSend(serialize(runs));
      setRuns([]);
      select({ start: 0, end: 0 });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="cm-compose">
      {runs.some(({ node }) => node.type !== "text" || node.href || node.marks?.length) ? (
        <div className="cm-preview">
          <CommentContent nodes={runs.map((r) => r.node)} name={name} />
        </div>
      ) : null}
      {choices.length > 0 ? (
        <div role="listbox" aria-label={t("thread.mention")} id={listId} className="cm-choices">
          {choices.map((p, i) => (
            <Button
              role="option"
              aria-selected={i === current}
              id={listId + i}
              key={p.id}
              variant={i === current ? "soft" : "ghost"}
              size="sm"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => mention(p)}
            >
              {p.name}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="cm-line cm-reply">
        {selfName && (
          <Avatar size="sm" color="me" name={selfName} initials={initialsOf(selfName, "")} />
        )}
        <Textarea
          ref={input}
          rows={1}
          value={value}
          disabled={busy}
          aria-label={label}
          placeholder={label}
          aria-autocomplete="list"
          aria-controls={choices.length ? listId : undefined}
          aria-activedescendant={choices.length ? listId + current : undefined}
          onSelect={({ currentTarget: e }) => {
            setRange({ start: e.selectionStart, end: e.selectionEnd });
            setIndex(0);
          }}
          onChange={({ currentTarget: e }) => {
            setRuns(edit(runs, e.value, e.selectionStart));
            setRange({ start: e.selectionStart, end: e.selectionEnd });
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (choices.length && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
              e.preventDefault();
              setIndex(
                (current + choices.length + (e.key === "ArrowUp" ? -1 : 1)) % choices.length,
              );
              return;
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              const choice = choices[current];
              if (choice) mention(choice);
              else void send();
            }
          }}
        />
        <Button
          icon
          size="sm"
          variant="primary"
          aria-label={t("thread.send")}
          disabled={!valid || busy || url !== null}
          onClick={() => void send()}
        >
          <Icon name="send" />
        </Button>
      </div>
      <div className="cm-line">
        {marks.map((mark) => (
          <Button
            key={mark}
            size="sm"
            variant="ghost"
            icon
            aria-label={labels[mark]}
            tip={labels[mark]}
            disabled={busy || range.start === range.end}
            onClick={() => {
              if (mark === "link") {
                setUrl("");
                return;
              }
              setRuns(format(runs, range, mark));
              select(range);
            }}
          >
            {mark === "bold" ? (
              <strong>{t("thread.b")}</strong>
            ) : mark === "italic" ? (
              <em>{t("thread.i")}</em>
            ) : (
              <Icon name={mark} />
            )}
          </Button>
        ))}
        <Button
          icon
          size="sm"
          variant="ghost"
          aria-label={t("thread.mention")}
          disabled={busy}
          onClick={() => {
            const tag = range.start && !/\s$/.test(value.slice(0, range.start)) ? " @" : "@";
            const end = range.start + tag.length;
            setRuns(replace(runs, range, [textRun(tag)]));
            select({ start: end, end });
          }}
        >
          <Icon name="at" />
        </Button>
        <AssetPickerButton
          disabled={busy}
          onPick={(ref) =>
            insert({
              label: t("thread.image"),
              node: { type: "image", assetId: ref.slice("asset://".length) },
            })
          }
        />
        {cancel ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={cancel}>
            {t("thread.cancel")}
          </Button>
        ) : null}
      </div>
      {url !== null ? (
        <div className="cm-line">
          <Input
            type="url"
            aria-label={t("thread.link")}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <Button
            size="sm"
            icon
            aria-label={t("thread.apply")}
            disabled={!link.safeParse(url).success}
            onClick={() => {
              setRuns(format(runs, range, "link", url));
              setUrl(null);
              select(range);
            }}
          >
            <Icon name="check" />
          </Button>
          <Button size="sm" icon aria-label={t("thread.cancel")} onClick={() => setUrl(null)}>
            <Icon name="close" />
          </Button>
        </div>
      ) : null}
      {error ? <div role="alert">{error}</div> : null}
      {!valid && value.trim() ? <div role="alert">{invalid}</div> : null}
    </div>
  );
}
