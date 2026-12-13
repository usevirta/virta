import { readFrameNode, setFrameModes } from "@virta/schema/ops";
import { useTokenPreview, useTokenSheet } from "../../canvas/frame/useTokenSheet";
import { useYValue } from "../../collab/useYValue";
import { TOKENS_PANEL } from "../../features/tokens/tokens-panel";
import { useT } from "../../i18n/hooks";
import { openPanel } from "../../shell/panels/registry";
import { Button, Icon, Prop, Section, Segmented, type IconName } from "../../ui";
import type {
  BoardId,
  CollectionId,
  ModeId,
  NodeId,
  ProjectDocAccessor,
  TokenSet,
} from "@virta/schema";
import "./right.css";

const AUTO = "auto";

type Collection = TokenSet["collections"][CollectionId];

/** The collections a frame or the board can switch: those with several modes. */
function switchable(tokens: TokenSet): Collection[] {
  return Object.values(tokens.collections).filter((collection) => collection.modes.length > 1);
}

/** The mode a collection shows by default: its first. */
function defaultMode(collection: Collection): ModeId | undefined {
  return collection.modes[0]?.id;
}

/** Sun and moon for light and dark modes, as in the board preview of the mock. */
function modeIcon(name: string): IconName | undefined {
  const lower = name.toLowerCase();
  if (lower.includes("dark")) return "moon";
  if (lower.includes("light")) return "sun";
  return undefined;
}

type FrameProps = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  frameId: NodeId;
  readOnly?: boolean;
};

/**
 * "Variable modes" of a frame (08 · Modes, "Change variable mode"): for each collection with
 * several modes, "Auto" (the board preview) or one of its modes, stored in `FrameNode.modes`.
 */
export function FrameModes({ project, boardId, frameId, readOnly }: FrameProps) {
  const t = useT("common");
  const { tokens } = useTokenSheet(project);
  const [preview] = useTokenPreview(project);
  const nodes = project.boards.at(boardId)?.record("nodes")?.at(frameId)?.y ?? null;
  const modes: Partial<Record<CollectionId, ModeId>> =
    useYValue(
      nodes,
      () => readFrameNode(project, boardId, frameId)?.modes ?? {},
      (a, b) => JSON.stringify(a) === JSON.stringify(b),
    ) ?? {};
  const collections = switchable(tokens);
  if (collections.length === 0) return null;
  return (
    <Section
      title={
        <span className="fp-title">
          <Icon name="variable" size="sm" />
          {t("frameModes.title")}
        </span>
      }
      aria-label={t("frameModes.title")}
      actions={
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            openPanel(TOKENS_PANEL);
          }}
        >
          {t("frameModes.edit")}
        </Button>
      }
    >
      {collections.map((collection) => {
        const forced = modes[collection.id];
        const value = collection.modes.some((mode) => mode.id === forced) ? forced! : AUTO;
        return (
          <Prop key={collection.id} label={collection.name}>
            <Segmented
              block
              aria-label={t("frameModes.collection", { name: collection.name })}
              value={value}
              disabled={readOnly}
              options={[
                { value: AUTO, label: t("frameModes.auto") },
                ...collection.modes.map((mode) => ({ value: mode.id, label: mode.name })),
              ]}
              onValueChange={(next) => {
                // Modes of collections or modes deleted since are dropped on the way.
                const kept = Object.fromEntries(
                  collections.flatMap((entry) => {
                    const mode = modes[entry.id];
                    return mode && entry.modes.some((option) => option.id === mode)
                      ? [[entry.id, mode]]
                      : [];
                  }),
                ) as Partial<Record<CollectionId, ModeId>>;
                if (next === AUTO) delete kept[collection.id];
                else kept[collection.id] = next;
                setFrameModes(project, boardId, frameId, kept);
              }}
            />
          </Prop>
        );
      })}
      <p className="v-micro">
        {t("frameModes.autoHint", {
          mode: (() => {
            const first = collections[0]!;
            const id = preview[first.id] ?? defaultMode(first);
            return first.modes.find((mode) => mode.id === id)?.name ?? "";
          })(),
        })}
      </p>
    </Section>
  );
}

type BoardProps = { project: ProjectDocAccessor };

/**
 * "Variables preview" of the board (16 · Themes): the modes frames on "Auto" show. Kept for this
 * session; independent of the UI theme.
 */
export function BoardTokenPreview({ project }: BoardProps) {
  const t = useT("common");
  const { tokens } = useTokenSheet(project);
  const [preview, setPreview] = useTokenPreview(project);
  const collections = switchable(tokens);
  if (collections.length === 0) return null;
  return (
    <Section
      title={
        <span className="fp-title">
          <Icon name="variable" size="sm" />
          {t("frameModes.previewTitle")}
        </span>
      }
      aria-label={t("frameModes.previewTitle")}
    >
      {collections.map((collection) => (
        <Prop key={collection.id} label={collection.name}>
          <Segmented
            block
            aria-label={t("frameModes.collection", { name: collection.name })}
            value={preview[collection.id] ?? defaultMode(collection) ?? ""}
            options={collection.modes.map((mode) => {
              const icon = modeIcon(mode.name);
              return { value: mode.id, label: mode.name, ...(icon ? { icon } : {}) };
            })}
            onValueChange={(next) => {
              setPreview({ ...preview, [collection.id]: next as ModeId });
            }}
          />
        </Prop>
      ))}
      <p className="v-micro">{t("frameModes.previewHint")}</p>
      <Button
        size="sm"
        block
        onClick={() => {
          openPanel(TOKENS_PANEL);
        }}
      >
        <Icon name="token" size="sm" />
        {t("frameModes.openTokens")}
      </Button>
    </Section>
  );
}

/**
 * Board preview of the variables panel: the first collection with several modes (the theme),
 * with the same session-long choice as the "Variables preview" of the inspector.
 */
export function BoardPreviewSwitch({ project }: BoardProps) {
  const t = useT("common");
  const { tokens } = useTokenSheet(project);
  const [preview, setPreview] = useTokenPreview(project);
  const collection = switchable(tokens)[0];
  if (!collection) return null;
  return (
    <div className="tk-preview">
      <span className="v-label">{t("frameModes.boardPreview")}</span>
      <Segmented
        aria-label={t("frameModes.collection", { name: collection.name })}
        value={preview[collection.id] ?? defaultMode(collection) ?? ""}
        options={collection.modes.map((mode) => {
          const icon = modeIcon(mode.name);
          return { value: mode.id, label: mode.name, ...(icon ? { icon } : {}) };
        })}
        onValueChange={(next) => {
          setPreview({ ...preview, [collection.id]: next as ModeId });
        }}
      />
    </div>
  );
}
