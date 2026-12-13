import { controlTimer, startTimer, timeLeft, type BoardTimer } from "@virta/schema";
import { useContext, useEffect, useState } from "react";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { definePanel, openPanel } from "../../shell/panels/registry";
import { Button, Field, Icon, Stack } from "../../ui";
import { clock } from "./clock";
import { TIMER, WorkshopContext, type Workshop } from "./workshop";
import "./workshop.css";

function useTimer({ board }: Workshop) {
  return useYValue(
    board.y,
    () => board.get("timer"),
    (a, b) =>
      a?.endsAt === b?.endsAt && a?.durationMs === b?.durationMs && a?.startedBy === b?.startedBy,
  );
}
function useRemaining(timer: BoardTimer, offset: number) {
  const [left, setLeft] = useState(() => timeLeft(timer, Date.now() + offset));
  useEffect(() => {
    if (!timer.endsAt) return;
    const handle = setInterval(() => {
      const remaining = timeLeft(timer, Date.now() + offset);
      setLeft(remaining);
      if (!remaining) clearInterval(handle);
    }, 250);
    return () => clearInterval(handle);
  }, [timer, offset]);
  return left;
}
function Countdown({ timer, chip, scope }: { timer: BoardTimer; chip: boolean; scope: Workshop }) {
  const t = useT(),
    left = useRemaining(timer, scope.offset);
  const display = clock(left);
  const paused = timer.endsAt === null;
  const note = !left ? t("workshop.done") : paused ? t("workshop.paused") : null;
  if (chip)
    return (
      <Button
        size="sm"
        className="ws-chip"
        data-done={!left}
        onClick={() => openPanel(TIMER)}
        tip={t("workshop.timer")}
        aria-label={t("workshop.timerLabel", { time: left ? display : t("workshop.done") })}
      >
        <Icon name={paused ? "pause" : "timer"} />
        <b role="timer">{display}</b>
        {note && <span className="v-muted">{note}</span>}
      </Button>
    );
  if (!left) return <Setup scope={scope} expired />;
  function stop() {
    controlTimer(scope.board, "stop", Date.now() + scope.offset);
  }
  const action = paused ? "resume" : "pause";
  return (
    <>
      <div className="ws-clock" role="timer" data-paused={paused}>
        {clock(left)}
      </div>
      <div className="ws-progress">
        <span style={{ width: (left / timer.durationMs) * 100 + "%" }} />
      </div>
      {paused && <span>{t("workshop.paused")}</span>}
      {scope.editor && (
        <div className="ws-center">
          <Button
            variant="primary"
            onClick={() => controlTimer(scope.board, action, Date.now() + scope.offset)}
          >
            <Icon name={paused ? "play" : "pause"} />
            {paused ? t("workshop.resume") : t("workshop.pause")}
          </Button>
          <Button onClick={stop}>
            <Icon name="undo" />
            {t("workshop.reset")}
          </Button>
        </div>
      )}
    </>
  );
}
function Setup({
  scope: { editor, board, offset },
  expired,
}: {
  scope: Workshop;
  expired: boolean;
}) {
  const t = useT();
  const [duration, setDuration] = useState<string>();
  const done = expired && duration === undefined;
  const minutes = Number(duration ?? "5");
  const valid = Number.isInteger(minutes) && minutes >= 1 && minutes <= 120;
  function reset() {
    controlTimer(board, "stop", Date.now() + offset);
  }
  return (
    <>
      {expired && <strong role="status">{t("workshop.done")}</strong>}
      <div className="ws-clock" data-done={done}>
        {clock(valid && !done ? minutes * 60000 : 0)}
      </div>
      <div className="ws-progress">{!done && <span />}</div>
      {editor ? (
        <>
          <div className="ws-center">
            {[1, 3, 5, 10, 15].map((m) => (
              <Button
                key={m}
                size="sm"
                active={m === minutes}
                onClick={() => setDuration(String(m))}
              >
                {t("workshop.minutes", { minutes: m })}
              </Button>
            ))}
          </div>
          <div className="ws-center">
            <span className="v-muted">{t("workshop.customLabel")}</span>
            <Field
              className="ws-custom"
              type="number"
              min={1}
              max={120}
              aria-label={t("workshop.custom")}
              post={t("workshop.unit")}
              value={duration ?? "5"}
              onChange={(e) => setDuration(e.currentTarget.value)}
            />
          </div>
          <div className="ws-center">
            <Button
              variant="primary"
              disabled={!valid}
              onClick={() => startTimer(board, editor, minutes, Date.now() + offset)}
            >
              <Icon name="play" />
              {t("workshop.start")}
            </Button>
            <Button disabled={!expired} onClick={reset}>
              <Icon name="undo" />
              {t("workshop.reset")}
            </Button>
          </div>
        </>
      ) : (
        <span>{t("workshop.editor")}</span>
      )}
    </>
  );
}
export function Timer({ scope, chip = false }: { scope: Workshop; chip?: boolean }) {
  const t = useT();
  const timer = useTimer(scope);
  const display = timer ? (
    <Countdown key={timer.endsAt ?? timer.durationMs} timer={timer} scope={scope} chip={chip} />
  ) : null;
  if (chip) return display;
  return (
    <Stack className="ws-timer">
      {display ?? <Setup scope={scope} expired={false} />}
      <div className="ws-center v-muted">
        <Icon name="users" />
        {t("workshop.visible", { names: scope.people.join(", ") })}
      </div>
    </Stack>
  );
}
definePanel({
  id: TIMER,
  titleKey: "workshop.timer",
  icon: "timer",
  placement: "modal",
  size: "sm",
  component: function TimerPanel() {
    const scope = useContext(WorkshopContext);
    return scope ? <Timer key={scope.boardId} scope={scope} /> : null;
  },
});
