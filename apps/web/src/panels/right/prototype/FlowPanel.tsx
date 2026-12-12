import { Flow, FlowTrigger, type BoardId, type ProjectDocAccessor } from "@virta/schema";
import { updateFlow } from "@virta/schema/ops";
import { useT } from "../../../i18n/hooks";
import { Button, Checkbox, Field, Icon, Prop, Section, Select } from "../../../ui";
import { useFrameOptions } from "./frame-options";

const DEFAULT_KEY = "Enter";
const DEFAULT_POSITION = "center";
const EASINGS = ["linear", "spring", "ease-in", "ease-out", "ease-in-out"] as const;

type Props = { project: ProjectDocAccessor; boardId: BoardId; flow: Flow; readOnly: boolean };

function preview(tile: Element | null, flow: Flow) {
  if (!tile || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const start: Record<Flow["animation"], Keyframe> = {
    instant: {},
    dissolve: { opacity: 0 },
    "slide-left": { transform: "translateX(120%)" },
    "slide-right": { transform: "translateX(-120%)" },
    "slide-up": { transform: "translateY(120%)" },
    push: { transform: "translateX(100%)" },
    smart: { transform: "translateX(-30%) scale(.65)", opacity: 0.4 },
  };
  tile.getAnimations().forEach((animation) => animation.cancel());
  tile.animate([start[flow.animation], { transform: "none", opacity: 1 }], {
    duration: flow.animation === "instant" ? 0 : flow.durationMs,
    easing:
      flow.easing === "spring"
        ? "cubic-bezier(.34,1.4,.64,1)"
        : CSS.supports("animation-timing-function", flow.easing)
          ? flow.easing
          : "ease-out",
  });
}

export function FlowPanel({ project, boardId, flow, readOnly }: Props) {
  const t = useT("common");
  const frames = useFrameOptions(project, boardId).filter(
    (f) => f.id !== flow.from.frameId || ("frameId" in flow.to && f.id === flow.to.frameId),
  );
  const write = (patch: Partial<Flow>) => {
    if (!readOnly) updateFlow(project, boardId, flow.id, patch);
  };
  function choice<T extends string>(
    label: string,
    value: string,
    values: readonly T[],
    name: (v: T) => string,
    change: (v: T) => void,
  ) {
    return (
      <Prop label={label}>
        <Select
          size="sm"
          aria-label={label}
          disabled={readOnly}
          value={value}
          onChange={(event) => {
            const option = values.find((v) => v === event.target.value);
            if (option) change(option);
          }}
        >
          {values.map((v) => (
            <option key={v} value={v}>
              {name(v)}
            </option>
          ))}
        </Select>
      </Prop>
    );
  }
  function field(label: string, value: string | number, change: (v: string) => void) {
    return (
      <Prop label={label}>
        <Field
          aria-label={label}
          disabled={readOnly}
          type={typeof value === "number" ? "number" : "text"}
          min={typeof value === "number" ? 0 : undefined}
          value={value}
          onChange={(event) => change(event.target.value)}
        />
      </Prop>
    );
  }
  const action = "action" in flow.to ? flow.to.action : flow.presentation;
  const actions = ["navigate", "overlay", "swap", "back", "close-overlay", "url"] as const;
  return (
    <>
      <Section
        title={
          <span className="pp-title">
            <Icon name="flow" size="sm" />
            {t("prototype.flow.interaction")}
          </span>
        }
        aria-label={t("prototype.flow.interaction")}
      >
        {choice(
          t("prototype.flow.trigger"),
          flow.trigger,
          FlowTrigger.options,
          (v) => t(`prototype.trigger.${v}`),
          (trigger) =>
            write({
              trigger,
              triggerParams:
                trigger === "keydown"
                  ? { key: flow.triggerParams?.key ?? DEFAULT_KEY }
                  : trigger === "after-delay"
                    ? { delayMs: flow.triggerParams?.delayMs ?? 800 }
                    : undefined,
            }),
        )}
        {flow.trigger === "keydown" &&
          field(t("prototype.flow.key"), flow.triggerParams?.key ?? DEFAULT_KEY, (key) =>
            write({ triggerParams: { key } }),
          )}
        {flow.trigger === "after-delay" &&
          field(t("prototype.flow.delay"), flow.triggerParams?.delayMs ?? 800, (v) =>
            write({ triggerParams: { delayMs: Number(v) } }),
          )}
        {choice(
          t("prototype.flow.action"),
          action,
          actions,
          (v) =>
            v === "url" || v === "back" || v === "close-overlay"
              ? t(`prototype.action.${v}`)
              : t(`prototype.presentation.${v}`),
          (v) => {
            const resetOverlay = { overlayPosition: undefined, closeOnOutsideClick: undefined };
            if (v === "back" || v === "url" || v === "close-overlay")
              write({ to: { action: v }, ...resetOverlay });
            else {
              const frameId = "frameId" in flow.to ? flow.to.frameId : frames[0]?.id;
              if (frameId)
                write({
                  presentation: v,
                  to: { frameId },
                  ...(v === "overlay" ? {} : resetOverlay),
                });
            }
          },
        )}
        {"frameId" in flow.to &&
          choice(
            t("prototype.flow.destination"),
            flow.to.frameId,
            frames.map((f) => f.id),
            (id) => {
              const f = frames.find((f) => f.id === id);
              if (!f) return t("prototype.missingFrame");
              const title = f.pageName || f.frameName || t("prototype.untitledFrame");
              return frames.some((other) => other.id !== id && other.pageName === f.pageName)
                ? t("prototype.flow.frameOption", { page: title, frame: f.frameName || id, id })
                : title;
            },
            (frameId) => write({ to: { frameId } }),
          )}
        {action === "url" &&
          "action" in flow.to &&
          field(t("prototype.flow.url"), flow.to.url ?? "", (url) =>
            write({ to: { action: "url", url } }),
          )}
        {action === "overlay" && (
          <>
            {choice(
              t("prototype.flow.position"),
              flow.overlayPosition ?? DEFAULT_POSITION,
              ["center", "bottom", "right"] as const,
              (v) => t(`prototype.flow.${v}`),
              (overlayPosition) => write({ overlayPosition }),
            )}
            <Checkbox
              disabled={readOnly}
              checked={flow.closeOnOutsideClick ?? true}
              onChange={(e) => write({ closeOnOutsideClick: e.target.checked })}
            >
              {t("prototype.flow.outside")}
            </Checkbox>
          </>
        )}
      </Section>
      <Section
        title={
          <span className="pp-title">
            <Icon name="spark" size="sm" />
            {t("prototype.flow.animation")}
          </span>
        }
        aria-label={t("prototype.flow.animation")}
      >
        {choice(
          t("prototype.flow.type"),
          flow.animation,
          Flow.shape.animation.options,
          (v) => t(`prototype.animation.${v}`),
          (animation) => write({ animation }),
        )}
        <div className="v-grid2">
          <Field
            aria-label={t("prototype.flow.duration")}
            disabled={readOnly}
            type="number"
            min={0}
            value={flow.durationMs}
            pre={<Icon name="clock" size="sm" />}
            post={t("prototype.flow.ms")}
            onChange={(event) => write({ durationMs: event.currentTarget.valueAsNumber })}
          />
          <Select
            aria-label={t("prototype.flow.easing")}
            size="sm"
            disabled={readOnly}
            value={flow.easing}
            onChange={(event) => write({ easing: event.currentTarget.value })}
          >
            {!EASINGS.some((v) => v === flow.easing) && <option>{flow.easing}</option>}
            {EASINGS.map((value) => (
              <option key={value} value={value}>
                {t(`prototype.easing.${value}`)}
              </option>
            ))}
          </Select>
        </div>
        <Button
          className="pp-motion"
          aria-label={t("prototype.flow.preview")}
          onClick={(event) => preview(event.currentTarget.lastElementChild, flow)}
        >
          <span aria-hidden="true" />
          <span aria-hidden="true" />
        </Button>
      </Section>
    </>
  );
}
