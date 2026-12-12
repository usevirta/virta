import {
  transact,
  Vid,
  type Snapshot,
  type Action,
  type ProjectDocAccessor,
  type SnapshotId,
} from "@virta/schema";
import { readSnapshot } from "@virta/schema/ops";
import { useState } from "react";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { Badge, Button, HStack, Icon, Input, Modal, Select, Spacer, Stack, Text } from "../../ui";
import "./repair.css";
import { ActionEditor } from "./recorder/ActionEditor";
import { acceptRepairs, editBrokenStep, repairTargets, type Decision } from "./repair-actions";

type Props = {
  project: ProjectDocAccessor;
  id: SnapshotId;
  editable: boolean;
  broken?: number | null;
};
export function RepairPanel({ project, id, editable, broken }: Props) {
  const snap = useYValue(
    project.snapshots.y,
    () => readSnapshot(project, id),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  if (!snap || (!snap.repair?.length && (broken == null || !snap.actions[broken]))) return null;
  return (
    <RepairReview
      key={JSON.stringify([snap.actions, snap.repair, broken])}
      {...{ project, id, editable, broken, snap }}
    />
  );
}

function RepairReview({ project, id, editable, broken, snap }: Props & { snap: Snapshot }) {
  const t = useT("common");
  const [open, setOpen] = useState(false);
  const [vid, setVid] = useState("");
  const [choices, setChoices] = useState<Record<string, number>>({});
  const ui = useT("ui");
  const [accepted, setAccepted] = useState<Decision[]>([]);
  const [edit, setEdit] = useState<{ targetIndex: number; vid: Vid } | "remove" | null>(null);
  const close = () => {
    setOpen(false);
    setAccepted([]);
    setEdit(null);
    setChoices({});
    setVid("");
  };
  const repairs = snap.repair ?? [];
  const failed = broken != null ? snap.actions[broken] : undefined;

  const choicesFor = (action: Action, key: string, proposed?: string) => {
    const targets = repairTargets(action);
    const options = targets.flatMap((target, index) =>
      !proposed || (target.vid && target.fallback && target.vid !== proposed)
        ? [
            {
              index,
              label:
                target.vid ??
                target.fallback?.name ??
                target.fallback?.text ??
                target.fallback?.css ??
                target.fallback?.role,
            },
          ]
        : [],
    );
    const selected =
      options.length === 1
        ? options[0]?.index
        : options.find((option) => option.index === choices[key])?.index;
    const control = options.length > 1 && (
      <Select
        aria-label={t("recorder.target")}
        value={selected ?? ""}
        onChange={(e) => setChoices({ ...choices, [key]: Number(e.target.value) })}
      >
        <option value="" disabled>
          {t("recorder.target")}
        </option>
        {options.map((o) => (
          <option key={o.index} value={o.index}>
            {o.label}
          </option>
        ))}
      </Select>
    );
    return { selected, control };
  };
  const rows = repairs.flatMap((p, proposalIndex) => {
    const action = snap.actions[p.actionIndex];
    if (!action) return [];
    const key = `${p.actionIndex}-${p.proposedVid}-${proposalIndex}`;
    return [{ p: { ...p, proposalIndex }, action, key, ...choicesFor(action, key, p.proposedVid) }];
  });
  const pending = rows.filter(
    ({ p }) =>
      !(edit && broken === p.actionIndex) &&
      !accepted.some((d) => d.proposalIndex === p.proposalIndex),
  );
  const all = [...accepted, ...pending.map((r) => ({ ...r.p, targetIndex: r.selected }))];
  const uniqueTargets = new Set(all.map((d) => `${d.actionIndex}-${d.targetIndex}`));
  const healthy = !pending.length && (!failed || !!edit);
  const target = failed && choicesFor(failed, "broken");
  const save = () => {
    const current = readSnapshot(project, id);
    if (
      !editable ||
      !healthy ||
      JSON.stringify([current?.actions, current?.repair]) !==
        JSON.stringify([snap.actions, snap.repair])
    )
      return;
    transact(project.doc, "user", () => {
      acceptRepairs(project, id, snap.actions, accepted);
      if (edit && broken != null)
        editBrokenStep(
          project,
          id,
          readSnapshot(project, id)!.actions,
          broken,
          edit === "remove" ? undefined : edit,
        );
    });
    close();
  };
  return (
    <>
      <Button size="sm" className="fr-badge fr-badge--warn" onClick={() => setOpen(true)}>
        <Icon name="warning" />
        {t("repair.badge")}
      </Button>
      {open && (
        <Modal
          open
          onOpenChange={(next) => {
            if (!next) close();
          }}
          size="lg"
          title={t("repair.title")}
          className="repair-modal"
          footer={
            <>
              <Button variant="ghost" onClick={close}>
                {ui("close")}
              </Button>
              <Spacer />
              <Button
                disabled={
                  !editable ||
                  !pending.length ||
                  uniqueTargets.size !== all.length ||
                  pending.some((r) => r.selected === undefined)
                }
                onClick={() => setAccepted(all)}
              >
                {t("repair.all")}
              </Button>
              <Button variant="primary" disabled={!editable || !healthy} onClick={save}>
                {t("repair.save")}
              </Button>
            </>
          }
        >
          <Stack className="repair-rows">
            <HStack>
              <Icon name="replay" />
              <Text variant="label">{snap.name}</Text>
              <Spacer />
              <Badge tone={healthy ? "success" : "warning"}>
                {healthy ? t("repair.healthy") : t("repair.badge")}
              </Badge>
            </HStack>
            {rows.map(({ p, action, key, selected, control }) => (
              <HStack key={key} className="repair-row">
                <Badge>{p.actionIndex + 1}</Badge>
                <Stack>
                  <ActionEditor action={action} />
                  <Text variant="micro" tone="muted">
                    {t("repair.proposed")}
                  </Text>
                  <Text variant="mono">{p.proposedVid}</Text>
                  {pending.some((r) => r.key === key) && control}
                </Stack>
                <Spacer />
                {pending.some((r) => r.key === key) ? (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={
                      !editable ||
                      selected === undefined ||
                      accepted.some(
                        (d) => d.actionIndex === p.actionIndex && d.targetIndex === selected,
                      )
                    }
                    onClick={() => setAccepted([...accepted, { ...p, targetIndex: selected }])}
                  >
                    {t("repair.accept")}
                  </Button>
                ) : (
                  <Badge tone="success">
                    <Icon name="check" />
                    {t("repair.done")}
                  </Badge>
                )}
              </HStack>
            ))}
            {failed && broken != null && !edit && (
              <Stack className="repair-row">
                <HStack>
                  <Badge tone="danger">{broken + 1}</Badge>
                  <ActionEditor action={failed} />
                </HStack>
                {target?.control}
                <Input
                  aria-label={t("recorder.target")}
                  placeholder={t("recorder.target")}
                  value={vid}
                  onChange={(e) => setVid(e.target.value)}
                />
                <HStack>
                  <Button
                    disabled={
                      !editable || target?.selected === undefined || !Vid.safeParse(vid).success
                    }
                    onClick={() => {
                      if (target?.selected !== undefined)
                        setEdit({
                          targetIndex: target.selected,
                          vid: Vid.parse(vid),
                        });
                    }}
                  >
                    {t("repair.replace")}
                  </Button>
                  <Button disabled={!editable} onClick={() => setEdit("remove")}>
                    {t("recorder.remove")}
                  </Button>
                </HStack>
              </Stack>
            )}
          </Stack>
        </Modal>
      )}
    </>
  );
}
