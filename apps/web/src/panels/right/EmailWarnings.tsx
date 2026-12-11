import { EMAIL_RULES, type EmailRuleId, type EmailWarning } from "@virta/render/email-lint";
import { Page, PageId, type BoardId, type NodeId, type ProjectDocAccessor } from "@virta/schema";
import { useYValue } from "../../collab/useYValue";
import { CODE_DRAWER } from "../../editor/code/tabs";
import { useT } from "../../i18n/hooks";
import { definePanel, openPanel, type PanelProps } from "../../shell/panels/registry";
import { Badge, Button, Chip, EmptyState, Icon, Section } from "../../ui";
import { useLeftPanel } from "../left/left-context";
import { useEmailRuleText, useFieldLabel } from "./email-rule-text";
import { useEmailWarnings } from "./use-email-warnings";
import "./right.css";

/** The email compatibility drawer (mock `email.warnings`). */
export const EMAIL_PANEL = "email.warnings";
export type EmailPanelParams = { pageId: PageId };

/** Places listed per check; the count above says how many there are. */
const MAX_PLACES = 8;

type PageInfo = { id: PageId; name: string; kind: string; sourceDocId: string };

const samePage = (a: PageInfo | null, b: PageInfo | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.id === b.id &&
    a.name === b.name &&
    a.kind === b.kind &&
    a.sourceDocId === b.sourceDocId);

function readPage(project: ProjectDocAccessor, pageId: string | null): PageInfo | null {
  if (pageId === null) return null;
  const key = PageId.safeParse(pageId);
  if (!key.success) return null;
  const parsed = Page.safeParse(project.pages.get(key.data));
  if (!parsed.success) return null;
  const { id, name, kind, sourceDocId } = parsed.data;
  return { id, name, kind, sourceDocId };
}

function usePage(project: ProjectDocAccessor | null, pageId: string | null): PageInfo | null {
  return (
    useYValue(
      project?.pages.y ?? null,
      () => (project ? readPage(project, pageId) : null),
      samePage,
    ) ?? null
  );
}

/** Warnings grouped by check, in the order of `EMAIL_RULES`. */
function byRule(warnings: readonly EmailWarning[]): [EmailRuleId, EmailWarning[]][] {
  return EMAIL_RULES.map(
    (rule) =>
      [rule, warnings.filter((warning) => warning.rule === rule)] as [EmailRuleId, EmailWarning[]],
  ).filter(([, hits]) => hits.length > 0);
}

type HealthProps = { project: ProjectDocAccessor; boardId: BoardId; frameId: NodeId };

/**
 * Health of an email page's frame (mock Design section Health): how many unsupported constructs
 * the page has and the review drawer. Other pages show nothing.
 */
export function EmailWarnings({ project, boardId, frameId }: HealthProps) {
  const t = useT("common");
  const ruleText = useEmailRuleText();
  const node = project.boards.at(boardId)?.record("nodes")?.at(frameId)?.y ?? null;
  const pageId =
    useYValue(node, () => {
      const value = node?.get("pageId");
      return typeof value === "string" ? value : null;
    }) ?? null;
  const page = usePage(project, pageId);
  const warnings = useEmailWarnings(project, page?.kind ?? null, page?.sourceDocId ?? null);
  if (page === null || page.kind !== "email") return null;
  const groups = byRule(warnings);
  const clear = warnings.length === 0;
  const summary = groups
    .slice(0, 3)
    .map(([rule]) => ruleText(rule).title)
    .join(", ");
  return (
    <Section
      title={
        <span className="fp-title">
          <Icon name="warning" size="sm" />
          {t("orphans.section")}
        </span>
      }
      aria-label={t("emailLint.title")}
      data-testid="email-health"
    >
      <div className={clear ? "ow-issue ow-issue--ok" : "ow-issue"}>
        <Icon name="mail" />
        <div className="ow-issue__body">
          <b>
            {clear ? t("emailLint.healthClear") : t("emailLint.health", { count: warnings.length })}
          </b>
          {clear ? null : <div className="v-micro">{summary}</div>}
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            openPanel(EMAIL_PANEL, { pageId: page.id } satisfies EmailPanelParams);
          }}
        >
          {t("emailLint.review")}
        </Button>
      </div>
    </Section>
  );
}

/** One check with what it found: why it matters and where, each place opening the code. */
function RuleCard({ rule, hits }: { rule: EmailRuleId; hits: EmailWarning[] }) {
  const t = useT("common");
  const ruleText = useEmailRuleText();
  const fieldLabel = useFieldLabel();
  const text = ruleText(rule);
  return (
    <div className="ew-warn" data-rule={rule}>
      <span className="ew-warn__ic">
        <Icon name="warning" />
      </span>
      <div className="ew-warn__body">
        <b>{text.title}</b>
        <p className="ew-sub">{text.detail}</p>
        <div className="ew-row ew-row--wrap">
          <span className="ew-sub">{t("emailLint.places", { count: hits.length })}</span>
          {hits.slice(0, MAX_PLACES).map((hit) => {
            const location = t("emailLint.location", {
              field: fieldLabel(hit.field),
              line: hit.startLine,
            });
            return (
              <Button
                key={`${hit.field}:${hit.startLine}:${hit.startColumn}:${hit.subject}`}
                variant="ghost"
                size="sm"
                aria-label={t("emailLint.showInCode", { location })}
                onClick={() => {
                  openPanel(CODE_DRAWER, { tab: hit.field });
                }}
              >
                <Icon name="code" size="sm" />
                <span className="v-mono">{hit.subject}</span>
                <span className="ew-sub">{location}</span>
              </Button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * Email compatibility (drawer `email.warnings`): the page's unsupported constructs grouped by
 * check, the checks it passes and what the check covers. Read only; it never blocks editing.
 */
export function EmailWarningsPanel({ params }: PanelProps<EmailPanelParams>) {
  const t = useT("common");
  const ruleText = useEmailRuleText();
  const panel = useLeftPanel();
  const project = panel?.project ?? null;
  const page = usePage(project, params?.pageId ?? null);
  const warnings = useEmailWarnings(project, page?.kind ?? null, page?.sourceDocId ?? null);
  if (page === null || page.kind !== "email") {
    return (
      <EmptyState icon="mail" title={t("emailLint.title")}>
        {t("emailLint.noPage")}
      </EmptyState>
    );
  }
  const groups = byRule(warnings);
  const passed = EMAIL_RULES.filter((rule) => !groups.some(([hit]) => hit === rule));
  return (
    <div className="ew-stack" data-testid="email-warnings">
      <div className="ew-row">
        <div className="ew-grow">
          <b>{page.name}</b>
          <p className="ew-sub">{t("emailLint.checked")}</p>
        </div>
        {warnings.length > 0 ? (
          <Badge tone="warning">{t("emailLint.toReview", { count: warnings.length })}</Badge>
        ) : (
          <Badge tone="success">{t("emailLint.allClear")}</Badge>
        )}
      </div>
      {groups.length > 0 ? (
        groups.map(([rule, hits]) => <RuleCard key={rule} rule={rule} hits={hits} />)
      ) : (
        <div className="ew-ok">
          <Icon name="checkCircle" />
          <span>{t("emailLint.clearNote")}</span>
        </div>
      )}
      <div className="ew-label">{t("emailLint.passed")}</div>
      <div className="ew-row ew-row--wrap">
        {passed.map((rule) => (
          <Chip key={rule}>
            <Icon name="check" size="sm" />
            {ruleText(rule).ok}
          </Chip>
        ))}
      </div>
      <p className="ew-sub">{t("emailLint.flagged")}</p>
    </div>
  );
}

definePanel<EmailPanelParams>({
  id: EMAIL_PANEL,
  titleKey: "emailLint.title",
  icon: "mail",
  placement: "drawer",
  size: "lg",
  component: EmailWarningsPanel,
});
