import {
  changeVote,
  endVoting,
  startVoting,
  tallyVotes,
  type BoardVoting,
  type NodeId,
} from "@virta/schema";
import { readNodeText, stickyColorOf } from "@virta/schema/ops";
import { useContext, useMemo, useState, useSyncExternalStore } from "react";
import { useCamera } from "../../canvas/camera-hooks";
import { boardToScreen } from "../../canvas/coords";
import { readBoardNodes, sameBoardNodes } from "../../canvas/selection/board-nodes";
import { stickyFill } from "../../canvas/whiteboard/nodes/Sticky";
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
import { TIMER, useVoting, VOTING, WorkshopContext, type Workshop } from "./workshop";
import "./workshop.css";

function choices({ board }: Workshop) {
  const nodes = board.record("nodes");
  return (
    nodes?.ids().flatMap((id) => {
      const node = nodes.at(id)?.y;
      if (!node || node.get("type") === "group") return [];
      const color =
        node.get("type") === "sticky" ? stickyFill(stickyColorOf(node.get("color"))) : null;
      const name = node.get("name");
      return [
        {
          id,
          section: node.get("type") === "section",
          color,
          parent: node.get("parentId"),
          label: readNodeText(node) || (typeof name === "string" ? name : ""),
        },
      ];
    }) ?? []
  );
}
function Step({
  add,
  disabled,
  click,
  label,
}: {
  add: boolean;
  disabled: boolean;
  click: () => void;
  label: string;
}) {
  return (
    <Button
      icon
      size="sm"
      variant={add ? "soft" : "ghost"}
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
  const [limit, setLimit] = useState(5);
  const current = again === session ? undefined : session;
  const results = current && !current.active;
  const tally = useMemo(() => current && tallyVotes(current), [current]);
  const left = (current?.votesPerUser ?? 0) - (editor ? (tally?.used.get(editor) ?? 0) : 0);
  const notes =
    useYValue(
      board.y,
      () => choices(scope),
      (a, b) => JSON.stringify(a) === JSON.stringify(b),
    ) ?? [];
  const selectionIds = new Set<unknown>(selected);
  const picked = notes.filter(
    (n) => (!n.section && selectionIds.has(n.id)) || (selectionIds.has(n.parent) && n.color),
  );
  const stickies = notes.filter((n) => n.color);
  const candidates = picked.length ? picked : stickies.length ? stickies : notes;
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
  function finish() {
    endVoting(board);
  }
  return (
    <Stack className="ws-voting">
      {!current ? (
        <>
          <p className="v-muted">{t("workshop.intro")}</p>
          <HStack className="ws-box">
            <strong>{t("workshop.per")}</strong>
            <Spacer />
            <Step
              add={false}
              label={t("workshop.fewer")}
              disabled={!editor || limit <= 1}
              click={() => setLimit(limit - 1)}
            />
            <output>{limit}</output>
            <Step
              add
              label={t("workshop.more")}
              disabled={!editor || limit >= 12}
              click={() => setLimit(limit + 1)}
            />
          </HStack>
          <HStack>
            <strong>{t("workshop.included")}</strong>
            <Spacer />
            <Badge>{rows.length}</Badge>
          </HStack>
        </>
      ) : results ? (
        <HStack>
          <strong>{t("workshop.results")}</strong>
          <span className="v-muted">
            {t("workshop.summary", { total: tally?.total, people: tally?.used.size })}
          </span>
          <Spacer />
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
            {editor && <strong>{t("workshop.left", { left, limit: current.votesPerUser })}</strong>}
          </HStack>
          {editor && <span className="v-muted">{t("workshop.private")}</span>}
          <div className="ws-people">
            {scope.people.map((name, i) => (
              <Chip key={i}>
                <Avatar name={name} initials={name.slice(0, 1)} size="sm" />
                {name}
              </Chip>
            ))}
          </div>
        </>
      )}
      {!rows.length && <p className="v-muted">{t("workshop.empty")}</p>}
      <div>
        {rows.map(({ id, color, label }, i) => {
          const mine = editor ? (tally?.votes[id]?.[editor] ?? 0) : 0;
          const name = label || t("workshop.node", { number: i + 1 });
          return (
            <HStack key={id} className="ws-row">
              {results && <b>{i + 1}</b>}
              {color && <Swatch color={color} />}
              <span className="v-ellipsis ws-label">{name}</span>
              {results ? (
                <>
                  <div className="ws-progress">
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
          <Button variant="ghost" onClick={() => setAgain(session)}>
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
          {current?.active ? t("workshop.hide") : t("thread.close")}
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
            <Button variant="primary" onClick={finish}>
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
  const tally = useMemo(() => tallyVotes(session), [session]);
  if (!editor) return null;
  const full = (tally.used.get(editor) ?? 0) >= session.votesPerUser;
  return (
    <>
      {nodes?.map(({ id, box }, index) => {
        if (!session.votes[id]) return null;
        const p = boardToScreen(box, camera);
        const mine = tally.votes[id]?.[editor] ?? 0;
        const name = t("workshop.node", { number: index + 1 });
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
