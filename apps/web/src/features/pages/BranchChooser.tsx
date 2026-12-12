import { useMemo, useState } from "react";
import {
  branchPage,
  branchSource,
  resolveBranch,
  type BranchContext,
  type Choice,
} from "../../collab/page-branches";
import { usePageSource } from "../../collab/usePageSource";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { definePanel, type PanelProps } from "../../shell/panels/registry";
import {
  Badge,
  Button,
  Card,
  CardHead,
  CardTitle,
  EmptyState,
  Grid,
  HStack,
  Icon,
  Spacer,
  Stack,
  cx,
} from "../../ui";
import { PreviewFrame } from "../components/editor/ComponentPreview";
import type { Draft } from "../../collab/offline";
import type { PageSource, PageSourceDocAccessor } from "@virta/schema";
import "./branch.css";

const choices = ["mine", "theirs", "both"] as const;
const sides = ["mine", "theirs"] as const;
export const BRANCH_PANEL = "offline.conflict";
export type BranchParams = BranchContext & { draft: Draft };

function useText(source: PageSourceDocAccessor | null, key: keyof PageSource) {
  return useYValue(source?.text(key) ?? null, () => source?.get(key) ?? "") ?? "";
}

// Highlight the changed range without a quadratic diff on large generated sources.
function Difference({ value, other }: { value: string; other: string }) {
  let start = 0;
  let end = 0;
  const limit = Math.min(value.length, other.length);
  while (start < limit && value[start] === other[start]) start++;
  while (start + end < limit && value[value.length - end - 1] === other[other.length - end - 1])
    end++;
  return (
    <pre>
      {value.slice(0, start)}
      <mark>{value.slice(start, value.length - end)}</mark>
      {value.slice(value.length - end)}
    </pre>
  );
}

export function BranchChooser({ params, close }: PanelProps<BranchParams>) {
  const t = useT("common");
  const { source, status, openable } = usePageSource(params?.draft.docId ?? null);
  const theirs = {
    html: useText(source, "html"),
    css: useText(source, "css"),
    js: useText(source, "js"),
    managedCss: useText(source, "managedCss"),
  };
  const [choice, choose] = useState<Choice>("mine");
  const [phase, setPhase] = useState<"ready" | "busy" | "error" | "done">("ready");
  const mine = useMemo(() => (params ? branchSource(params.draft) : null), [params]);
  if (!params || !mine) return null;
  const { ops, draft } = params;
  if (phase === "done")
    return (
      <EmptyState
        icon="checkCircle"
        title={t("branch.done")}
        action={
          <Button variant="primary" onClick={close}>
            {t("branch.close")}
          </Button>
        }
      >
        {t(`branch.result.${choice}`)}
      </EmptyState>
    );
  const page = branchPage(ops.project, draft.docId);
  const name = page?.name ?? t("branch.removed");

  const busy = phase === "busy";
  const apply = () => {
    setPhase("busy");
    void resolveBranch(params, draft, choice, theirs, t("branch.copy", { name })).then(
      () => setPhase("done"),
      () => setPhase("error"),
    );
  };
  return (
    <Stack className="branch">
      <HStack className="branch-warning">
        <Icon name="warning" />
        {t("branch.explain", { name })}
      </HStack>
      <Grid columns={2}>
        {sides.map((side) => {
          const value = side === "mine" ? mine : theirs;
          const kept = choice === "both" || side === choice;
          const title = t(`branch.version.${side}`);
          return (
            <Card key={side} className={cx("branch-version", kept && "is-kept")}>
              <CardHead>
                <CardTitle>{title}</CardTitle>
                <Spacer />
                {kept ? <Badge tone="accent">{t("branch.kept")}</Badge> : null}
              </CardHead>
              {side === "mine" || openable ? (
                <PreviewFrame
                  fit="fill"
                  staticFallback
                  className="branch-preview"
                  project={ops.project}
                  title={title}
                  {...value}
                />
              ) : null}
              <div className="branch-code" tabIndex={0} role="region" aria-label={title}>
                {source?.fields.map((key) =>
                  mine[key] === theirs[key] ? null : (
                    <div key={key}>
                      <b>{t(`code.tabs.${key}`)}</b>
                      {value[key] ? (
                        <Difference
                          value={value[key]}
                          other={side === "mine" ? theirs[key] : mine[key]}
                        />
                      ) : (
                        t("branch.empty")
                      )}
                    </div>
                  ),
                )}
              </div>
            </Card>
          );
        })}
      </Grid>
      <Grid columns={3}>
        {choices.map((option) => (
          <Button
            key={option}
            className="branch-choice"
            active={choice === option}
            disabled={busy || (option === "mine" && !page)}
            onClick={() => choose(option)}
          >
            <b>{t(`branch.action.${option}`)}</b>
            <span>{t(`branch.detail.${option}`)}</span>
          </Button>
        ))}
      </Grid>
      {phase === "error" ? <div role="alert">{t("branch.error")}</div> : null}
      <HStack>
        <Button variant="ghost" disabled={busy} onClick={close}>
          {t("branch.later")}
        </Button>
        <Spacer />
        <Button
          variant="primary"
          disabled={busy || (choice === "mine" && (!page || !openable || status !== "synced"))}
          onClick={apply}
        >
          {t("branch.apply")}
        </Button>
      </HStack>
    </Stack>
  );
}

definePanel<BranchParams>({
  id: BRANCH_PANEL,
  titleKey: "branch.title",
  placement: "modal",
  size: "xl",
  icon: "cloudOff",
  component: BranchChooser,
});
