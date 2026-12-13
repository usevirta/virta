import {
  changeVote,
  endVoting,
  startVoting,
  tallyVotes,
  VOTING_LIMIT,
  votingCandidates,
  type BoardVoting,
  type NodeId,
} from "@virta/schema";
import {
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { initialsOf } from "../../app/layout/initials";
import { useCamera } from "../../canvas/camera-hooks";
import { boardToScreen } from "../../canvas/coords";
import { readBoardNodes, sameBoardNodes } from "../../canvas/selection/board-nodes";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { definePanel, openPanel, type PanelProps } from "../../shell/panels/registry";
import { useShell } from "../../shell/shell-context";
import {
  Menu,
  ToolButton,
  Avatar,
  Badge,
  Button,
  Chip,
  Dot,
  HStack,
  Icon,
  Spacer,
  Stack,
  Swatch,
} from "../../ui";
import { Timer } from "./Timer";
import { useVotingChoices } from "./voting-choices";
import { TIMER, useVoting, VOTING, WorkshopContext, type Workshop } from "./workshop";
import "./workshop.css";

function Step({
  add,
  disabled,
  click,
  label,
  outlined,
}: {
  add: boolean;
  disabled: boolean;
  click: () => void;
  label: string;
  outlined?: boolean;
}) {
  return (
    <Button
      icon
      size="sm"
      variant={outlined ? undefined : add ? "soft" : "ghost"}
      disabled={disabled}
      onClick={click}
      aria-label={label}
      tip={label}
    >
      <Icon name={add ? "plus" : "minus"} />
    </Button>
  );
}
export function Voting({ scope, close }: { scope: Workshop; close: () => void }) {
  const t = useT();
  const { board, editor, selection, camera } = scope;
  const selected = useSyncExternalStore(selection.subscribe, selection.getSnapshot);
  const session = useVoting(board);
  const [again, setAgain] = useState<BoardVoting>();
  const [limit, setLimit] = useState<number>(VOTING_LIMIT.default);
  const current = again === session ? undefined : session;
  const results = current && !current.active;
  const tally = useMemo(() => current && tallyVotes(current), [current]);
  const left = (current?.votesPerUser ?? 0) - (editor ? (tally?.used.get(editor) ?? 0) : 0);
  const list = useRef<HTMLDivElement>(null);
  const notes = useVotingChoices(scope);
  const candidates = votingCandidates(notes, selected);
  const rows = current ? notes.filter((n) => current.votes[n.id]) : candidates;
  const score = (id: NodeId) => tally?.totals.get(id) ?? 0;
  if (results) rows.sort((a, b) => score(b.id) - score(a.id));
  const max = rows[0] ? score(rows[0].id) : 0;
  function selectTop() {
    selection.set(
      rows
        .filter((n) => score(n.id) > 0)
        .slice(0, 3)
        .map((n) => n.id),
    );
    camera.zoomToSelection();
    close();
  }
  const resetScroll = useRef(false);
  const phase = !current ? "setup" : results ? "results" : "active";
  // The rows change after the session updates, so reset the scroll once the new phase renders.
  useLayoutEffect(() => {
    if (!resetScroll.current) return;
    resetScroll.current = false;
    list.current?.scrollTo(0, 0);
  }, [phase]);
  function focusList() {
    resetScroll.current = true;
    list.current?.focus({ preventScroll: true });
  }
  return (
    <Stack className="ws-voting">
      {!current ? (
        <>
          <p className="v-muted">{t("workshop.intro")}</p>
          <HStack className="ws-box">
            <div className="ws-grow">
              <strong>{t("workshop.per")}</strong>
              <div className="v-muted ws-sub">{t("workshop.perHint")}</div>
            </div>
            <HStack className="ws-stepper">
              <Step
                outlined
                add={false}
                label={t("workshop.fewer")}
                disabled={!editor || limit <= VOTING_LIMIT.min}
                click={() => setLimit(limit - 1)}
              />
              <output>{limit}</output>
              <Step
                outlined
                add
                label={t("workshop.more")}
                disabled={!editor || limit >= VOTING_LIMIT.max}
                click={() => setLimit(limit + 1)}
              />
            </HStack>
          </HStack>
        </>
      ) : results ? (
        <HStack>
          <div className="ws-grow">
            <div className="ws-big">{t("workshop.results")}</div>
            <div className="v-muted ws-sub">
              {t("workshop.summary", { total: tally?.total, people: tally?.used.size })}
            </div>
          </div>
          <Badge tone="success">{t("workshop.ended")}</Badge>
        </HStack>
      ) : (
        <>
          <HStack>
            <Badge tone="success">
              <Dot />
              {t("workshop.live")}
            </Badge>
            <Spacer />
            {editor && (
              <strong aria-live="polite">
                {t("workshop.left", { left, limit: current.votesPerUser })}
              </strong>
            )}
          </HStack>
          {editor && <span className="v-muted">{t("workshop.private")}</span>}
          <div className="ws-people">
            {scope.people.map((name, i) => (
              <Chip key={i}>
                <Avatar name={name} initials={initialsOf(name, "")} size="sm" />
                <span className="v-ellipsis" title={name}>
                  {name}
                </span>
              </Chip>
            ))}
          </div>
        </>
      )}
      {!rows.length && <p className="v-muted">{t("workshop.empty")}</p>}
      <div
        className={current ? "ws-list" : "ws-list ws-box ws-box--line"}
        ref={list}
        role="region"
        aria-label={t("workshop.included")}
        tabIndex={0}
      >
        {!current && (
          <HStack className="ws-head">
            <strong>{t("workshop.included")}</strong>
            <Spacer />
            <Badge>{rows.length}</Badge>
          </HStack>
        )}
        {rows.map(({ id, color, label, icon }, i) => {
          const mine = editor ? (tally?.votes[id]?.[editor] ?? 0) : 0;
          const name = label || t("workshop.node", { number: i + 1 });
          return (
            <HStack key={id} className="ws-row">
              {results && <b className="ws-rank">{i + 1}</b>}
              {color ? <Swatch color={color} /> : <Icon name={icon} size="sm" />}
              <span className="v-ellipsis ws-label" title={name}>
                {name}
              </span>
              {results ? (
                <>
                  <div className="ws-progress" data-top={i === 0 && score(id) > 0}>
                    <span style={{ width: (score(id) / Math.max(1, max)) * 100 + "%" }} />
                  </div>
                  <b>{score(id)}</b>
                </>
              ) : current && editor ? (
                <>
                  <span className="ws-dots">
                    {Array.from({ length: Math.min(12, mine) }, (_, i) => (
                      <Dot key={i} />
                    ))}
                  </span>
                  <b>{mine}</b>
                  <Step
                    add={false}
                    disabled={!mine}
                    label={t("workshop.remove", { name })}
                    click={() => changeVote(board, editor, id, -1)}
                  />
                  <Step
                    add
                    disabled={left <= 0}
                    label={t("workshop.add", { name })}
                    click={() => changeVote(board, editor, id, 1)}
                  />
                </>
              ) : null}
            </HStack>
          );
        })}
      </div>
      {!editor && !results && <span className="v-muted">{t("workshop.editor")}</span>}
      <HStack className="ws-actions">
        {results && editor && (
          <Button
            variant="ghost"
            onClick={() => {
              focusList();
              setAgain(session);
            }}
          >
            {t("workshop.again")}
          </Button>
        )}
        {results && (
          <Button disabled={!max} onClick={selectTop}>
            <Icon name="target" />
            {t("workshop.top")}
          </Button>
        )}
        <Button variant={results ? "primary" : "ghost"} onClick={close}>
          {current?.active
            ? t("workshop.hide")
            : results
              ? t("workshop.finish")
              : t("workshop.cancel")}
        </Button>
        {editor &&
          (!current ? (
            <Button
              variant="primary"
              disabled={!rows.length}
              onClick={() => {
                if (
                  startVoting(
                    board,
                    rows.map((n) => n.id),
                    limit,
                  )
                )
                  close();
              }}
            >
              <Icon name="vote" />
              {t("workshop.begin")}
            </Button>
          ) : current.active ? (
            <Button
              variant="primary"
              onClick={() => {
                focusList();
                endVoting(board);
              }}
            >
              {t("workshop.end")}
            </Button>
          ) : null)}
      </HStack>
    </Stack>
  );
}
function VotingPanel({ close }: PanelProps) {
  const scope = useContext(WorkshopContext);
  return scope ? <Voting key={scope.boardId} scope={scope} close={close} /> : null;
}
definePanel({
  id: VOTING,
  titleKey: "workshop.voting",
  icon: "vote",
  placement: "modal",
  size: "md",
  component: VotingPanel,
});

function VoteTargets({ scope, session }: { scope: Workshop; session: BoardVoting }) {
  const t = useT();
  const { board, editor, project, boardId } = scope;
  const camera = useCamera(scope.camera);
  const nodes = useYValue(board.y, () => readBoardNodes(project, boardId), sameBoardNodes);
  const choices = useVotingChoices(scope);
  const labels = new Map(choices.map(({ id, label }) => [id, label]));
  const tally = useMemo(() => tallyVotes(session), [session]);
  if (!editor) return null;
  const full = (tally.used.get(editor) ?? 0) >= session.votesPerUser;
  return (
    <>
      {nodes?.map(({ id, box }, index) => {
        if (!session.votes[id]) return null;
        const p = boardToScreen(box, camera);
        const mine = tally.votes[id]?.[editor] ?? 0;
        const name = labels.get(id) || t("workshop.node", { number: index + 1 });
        return (
          <div
            key={id}
            className="ws-target"
            style={{
              left: p.x,
              top: p.y,
              width: box.w * camera.zoom,
              height: box.h * camera.zoom,
              transform: "rotate(" + box.rotation + "deg)",
            }}
          >
            <Button
              className="ws-hit"
              variant="ghost"
              disabled={full}
              aria-label={t("workshop.add", { name })}
              onClick={() => changeVote(board, editor, id, 1)}
            />
            {mine > 0 && (
              <Button
                className="ws-mine"
                variant="primary"
                size="sm"
                aria-label={t("workshop.remove", { name })}
                onClick={() => changeVote(board, editor, id, -1)}
              >
                <Dot />
                {mine}
                <Icon name="minus" />
              </Button>
            )}
          </div>
        );
      })}
    </>
  );
}
/** The dots a finished vote left on each item, shown at the bottom of the item on the board. */
function VoteResults({ scope, session }: { scope: Workshop; session: BoardVoting }) {
  const { board, project, boardId } = scope;
  const camera = useCamera(scope.camera);
  const nodes = useYValue(board.y, () => readBoardNodes(project, boardId), sameBoardNodes);
  const totals = useMemo(() => tallyVotes(session).totals, [session]);
  return (
    <>
      {nodes?.map(({ id, box }) => {
        const count = totals.get(id) ?? 0;
        if (!count) return null;
        const p = boardToScreen(box, camera);
        return (
          <div
            key={id}
            className="ws-target ws-result"
            aria-hidden="true"
            style={{
              left: p.x,
              top: p.y,
              width: box.w * camera.zoom,
              height: box.h * camera.zoom,
              transform: "rotate(" + box.rotation + "deg)",
            }}
          >
            {Array.from({ length: Math.min(12, count) }, (_, i) => (
              <Dot key={i} />
            ))}
          </div>
        );
      })}
    </>
  );
}
export function WorkshopLayer({ select }: { select: boolean }) {
  const scope = useContext(WorkshopContext);
  return scope ? <Live scope={scope} select={select} /> : null;
}
function Live({ scope, select }: { scope: Workshop; select: boolean }) {
  const t = useT();
  const session = useVoting(scope.board);
  const used = useMemo(() => (session?.active ? tallyVotes(session).used : null), [session]);
  const left = session && scope.editor ? session.votesPerUser - (used?.get(scope.editor) ?? 0) : 0;
  return (
    <div className="ws-layer">
      {session?.active && select && scope.editor && <VoteTargets scope={scope} session={session} />}
      {session && !session.active && <VoteResults scope={scope} session={session} />}
      <HStack className="ws-live">
        {session && (
          <Button size="sm" onClick={() => openPanel(VOTING)}>
            <Icon name="vote" />
            {session.active
              ? scope.editor
                ? t("workshop.left", { left, limit: session.votesPerUser })
                : t("workshop.live")
              : t("workshop.results")}
          </Button>
        )}
        <Timer scope={scope} chip />
      </HStack>
    </div>
  );
}

export function WorkshopMenu() {
  const t = useT(),
    { mode } = useShell();
  const label = t("workshop.tools");
  return (
    <Menu
      aria-label={label}
      placement={mode === "focus" ? "top-start" : "bottom-start"}
      trigger={<ToolButton icon="vote" label={label} dock={mode === "focus"} caret />}
      items={[
        { label: t("workshop.voting"), icon: "vote", onSelect: () => openPanel(VOTING) },
        { label: t("workshop.timer"), icon: "timer", onSelect: () => openPanel(TIMER) },
      ]}
    />
  );
}
