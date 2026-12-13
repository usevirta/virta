import { newId, type Action, type SnapshotId } from "@virta/schema";
import { MAX_NAME_LENGTH } from "@virta/schema/ops";
import { recordedActions } from "@virta/snapshot/editing";
import {
  createContext,
  useContext,
  Fragment,
  useEffect,
  useId,
  useEffectEvent,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useT } from "../../../i18n/hooks";
import { Button, Drawer, HStack, Icon, Input, Stack, Text, cx } from "../../../ui";
import { Timeline } from "./Timeline";
import type { FrameHostState } from "../../../canvas/frame/FrameHost";
import type { FrameSnapshot } from "@virta/render/parts";
import "./recorder.css";

// The pill stays in canvas chrome, outside the zoomed and clipped frame.
export const RecorderHost = createContext<HTMLElement | null>(null);
type Props = {
  initial: FrameSnapshot | undefined;
  deterministic: boolean;
  frameName: string;
  baseName: string;
  close: () => void;
  save: (name: string, actions: Action[], snapshotId: SnapshotId) => boolean;
  children: (
    preview: FrameSnapshot,
    stopping: boolean,
    receive: (state: FrameHostState) => void,
  ) => ReactNode;
};

export function RecorderPanel({
  initial,
  deterministic,
  frameName,
  baseName,
  close,
  save,
  children,
}: Props) {
  const t = useT("common");
  const host = useContext(RecorderHost);
  const [timeline, setTimeline] = useState(true);
  const [notice, setNotice] = useState<
    "recorder.timeout" | "recorder.interrupted" | "recorder.saveFailed"
  >();
  const [seed] = useState(() => newId<"SnapshotId">());
  const [base, setBase] = useState<Action[]>(() => [...(initial?.actions ?? [])]);
  const [take, setTake] = useState(0);
  const [capture, setCapture] = useState(true);
  const [stopRequest, setStopRequest] = useState<{ saveAs?: string } | null>(null);
  const stopping = stopRequest !== null;
  const [stream, setStream] = useState<FrameHostState["recording"]>(null);
  const [failure, setFailure] = useState<string>();
  const [name, setName] = useState("");
  const preview = useMemo(
    () => ({ seed, deterministic, actions: base, record: capture }),
    [seed, deterministic, base, capture],
  );
  const actions = useMemo(() => recordedActions(base, stream?.actions), [base, stream]);
  const saveSnapshot = (name: string, actions: Action[]) => {
    setNotice(save(name, actions, seed) ? undefined : "recorder.saveFailed");
  };
  const forcePause = useEffectEvent(() => {
    setBase(actions);
    setStream(null);
    setCapture(false);
    setStopRequest(null);
    setNotice("recorder.timeout");
  });
  useEffect(() => {
    if (!stopping) return;
    const timeout = setTimeout(forcePause, 5000);
    return () => clearTimeout(timeout);
  }, [stopping]);
  const receive = (state: FrameHostState) => {
    setFailure(state.snapshot?.failure?.reason);
    const recording = state.recording;
    if (!capture) return;
    if (recording?.active) {
      setStream(recording);
      return;
    }
    // A source reload can interrupt a recording. Keep the last published actions for review.
    const stopped = recording ?? stream;
    if (!stopped) return;
    const final = recordedActions(base, stopped.actions);
    setBase(final);
    setStream(null);
    setCapture(false);
    setStopRequest(null);
    if (stopRequest?.saveAs) {
      if (recording) saveSnapshot(stopRequest.saveAs, final);
      else setNotice("recorder.interrupted");
    }
  };
  const nameId = useId();
  const status = capture
    ? stream?.active
      ? t("recorder.recording")
      : t("recorder.preparing")
    : t("recorder.paused");
  const toggle = (variant?: "ghost" | "rec") => (
    <Button
      size="sm"
      variant={variant}
      disabled={capture && (stopping || (!stream?.active && !failure))}
      onClick={() => {
        if (!capture) {
          setTake(take + 1);
          setNotice(undefined);
          setCapture(true);
        } else if (failure) setCapture(false);
        else setStopRequest({});
      }}
    >
      <Icon name={capture ? "pause" : "record"} />
      {capture ? t("recorder.pause") : t("recorder.recordShort")}
    </Button>
  );
  const pill = (
    <div className="lk-banner" data-recorder={capture ? "recording" : "paused"}>
      <span className="rc-dot" />
      <span className="lk-banner__text" role="status">
        {status} <b>{frameName}</b> · {t("snapshots.steps", { count: actions.length })}
      </span>
      {toggle("ghost")}
      <Button
        size="sm"
        variant="ghost"
        aria-expanded={timeline}
        onClick={() => setTimeline(!timeline)}
      >
        {t("recorder.timeline")}
      </Button>
      <Button size="sm" variant="ghost" onClick={close}>
        {t("recorder.discardShort")}
      </Button>
    </div>
  );
  return (
    <>
      <Fragment key={take}>{children(preview, stopping, receive)}</Fragment>
      {host && createPortal(pill, host)}
      <Drawer
        className="recorder-drawer"
        open={timeline}
        size="sm"
        title={t("recorder.record")}
        onOpenChange={(open) => {
          setTimeline(open);
        }}
      >
        <Stack className="recorder-body">
          <Stack className="recorder-head">
            <span className={cx("recorder-status", capture && "is-recording")}>
              <span className="recorder-dot" aria-hidden="true" />
              {status}
            </span>
            <HStack className="recorder-frame">
              <Icon name="frame" size="sm" />
              <Text ellipsis>{frameName}</Text>
            </HStack>
          </Stack>
          {failure && (
            <Text role="alert">{t("canvas.frame.snapshotFailedTip", { reason: failure })}</Text>
          )}
          {stream?.truncated && <Text role="status">{t("recorder.limit")}</Text>}
          <HStack>
            {toggle(capture ? undefined : "rec")}
            {!capture && (
              <Button size="sm" disabled={!actions.length} onClick={() => setTake(take + 1)}>
                <Icon name="replay" />
                {t("recorder.replay")}
              </Button>
            )}
          </HStack>
          <HStack className="recorder-base">
            <Icon name="layers" size="sm" />
            <Text>{t("recorder.startsFrom", { name: baseName })}</Text>
          </HStack>
          <Timeline actions={actions} onChange={capture ? undefined : setBase} />
          <form
            className="recorder-save"
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim() || !actions.length || stopping) return;
              if (!capture) saveSnapshot(name, actions);
              else if (stream?.active) {
                setStopRequest({ saveAs: name });
              }
            }}
          >
            <Stack>
              {notice && (
                <Text role="alert">
                  {notice === "recorder.timeout"
                    ? t("recorder.timeout")
                    : notice === "recorder.interrupted"
                      ? t("recorder.interrupted")
                      : t("recorder.saveFailed")}
                </Text>
              )}
              <Stack>
                <label className="v-label" htmlFor={nameId}>
                  {t("snapshots.name")}
                </label>
                <HStack className="recorder-name">
                  <Input
                    id={nameId}
                    maxLength={MAX_NAME_LENGTH}
                    placeholder={t("recorder.namePlaceholder")}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                  <Button
                    variant="primary"
                    type="submit"
                    disabled={
                      stopping || (capture && !stream?.active) || !name.trim() || !actions.length
                    }
                  >
                    {t("recorder.save")}
                  </Button>
                </HStack>
              </Stack>
            </Stack>
          </form>
          <Button variant="ghost" onClick={close}>
            {t("recorder.discard")}
          </Button>
        </Stack>
      </Drawer>
    </>
  );
}
