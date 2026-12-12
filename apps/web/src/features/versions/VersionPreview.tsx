import { projectDoc } from "@virta/schema";
import { readBoards, readBoardNodes } from "@virta/schema/ops";
import { useLayoutEffect, useRef, useMemo, useState } from "react";
import * as Y from "yjs";
import { z } from "zod";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { createCameraStore } from "../../canvas/camera";
import { CameraContext } from "../../canvas/camera-hooks";
import { unionRects } from "../../canvas/coords";
import { FrameModeContext } from "../../canvas/frame/frame-mode";
import { NodeLayer } from "../../canvas/NodeLayer";
import { rotatedBounds } from "../../canvas/nodes/node-box";
import { TextEditContext } from "../../canvas/whiteboard/text-edit";
import { INITIAL_SNAPSHOT } from "../../collab/provider";
import { ProjectDocIdContext, SubdocPoolContext } from "../../collab/usePageSource";
import { useT } from "../../i18n/hooks";
import { Badge, List, Button, HStack, Icon, Scroll, Select, Spacer, Stack, Text } from "../../ui";
import { LinkedLibrariesLoader } from "../libraries/LinkedLibrariesLoader";
import type { SubdocPool } from "../../collab/subdoc-pool";
import "./versions.css";

const stateSchema = z.object({
  differences: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      kind: z.enum(["page", "component"]),
      change: z.enum(["added", "removed", "changed"]),
    }),
  ),
  root: z.object({ id: z.uuid(), state: z.base64() }),
  sources: z.record(z.uuid(), z.base64()),
});
const ready = { ...INITIAL_SNAPSHOT, status: "synced" as const, readOnly: true, openable: true };
function decode(state: string) {
  const doc = new Y.Doc();
  Y.applyUpdate(
    doc,
    Uint8Array.from(atob(state), (c) => c.charCodeAt(0)),
  );
  return doc;
}
export function SnapshotBoard({
  state,
  projectId,
}: {
  state: Pick<z.infer<typeof stateSchema>, "root" | "sources">;
  projectId?: string;
}) {
  const t = useT();
  const snapshot = useMemo(() => {
    const project = projectDoc(decode(state.root.state));
    const docs = new Map<string, Y.Doc>();
    const pool: SubdocPool = {
      acquire: (id) => {
        let doc = docs.get(id);
        if (!doc) {
          const bytes = state.sources[id];
          doc = bytes ? decode(bytes) : new Y.Doc();
          docs.set(id, doc);
        }
        return {
          docId: id,
          doc,
          awareness: null,
          release: () => {},
          connection: { getSnapshot: () => ready, subscribe: () => () => {} },
        };
      },
      openDocIds: () => [...docs.keys()],
      onDiscard: () => () => {},
      destroy: () => {
        for (const doc of docs.values()) doc.destroy();
      },
    };
    return { project, pool, boards: readBoards(project) };
  }, [state]);
  const [selected, setSelected] = useState("");
  const board = snapshot.boards.find((b) => b.id === selected) ?? snapshot.boards[0];
  const bounds =
    board &&
    unionRects(readBoardNodes(snapshot.project, board.id).map((n) => rotatedBounds(n.box)));
  const scroll = useRef<HTMLDivElement>(null);
  const [camera] = useState(() => createCameraStore());
  const [actual, setActual] = useState(false);
  const scene = useRef<HTMLDivElement>(null);
  const { x, y, w, h } = bounds ?? { x: 0, y: 0, w: 0, h: 0 };
  useLayoutEffect(() => {
    const el = scroll.current;
    const layer = scene.current;
    if (!el || !layer) return;
    el.scrollTo(0, 0);
    const update = () => {
      const width = el.clientWidth,
        height = el.clientHeight;
      const zoom = actual
        ? 1
        : Math.min(1, Math.max(1, width) / Math.max(1, w), Math.max(1, height) / Math.max(1, h));
      const left = Math.max(0, (width - w * zoom) / 2) - x * zoom,
        top = Math.max(0, (height - h * zoom) / 2) - y * zoom;
      layer.style.transform = `translate(${left}px, ${top}px) scale(${zoom})`;
      camera.setViewport({ width, height });
      camera.setCamera({ x: left - el.scrollLeft, y: top - el.scrollTop, zoom });
    };
    const observer = new ResizeObserver(update);
    observer.observe(el);
    el.addEventListener("scroll", update);
    update();
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, [camera, x, y, w, h, actual, board?.id]);
  return (
    <ProjectDocIdContext value={state.root.id}>
      <SubdocPoolContext value={snapshot.pool}>
        <Stack>
          {projectId && <LinkedLibrariesLoader projectId={projectId} project={snapshot.project} />}
          {board && (
            <HStack>
              <Select
                aria-label={t("versions.board")}
                value={board.id}
                onChange={(e) => setSelected(e.target.value)}
              >
                {snapshot.boards.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
              <Button size="sm" onClick={() => setActual((value) => !value)}>
                {actual ? t("versions.fit") : t("versions.actual")}
              </Button>
            </HStack>
          )}
          <Scroll ref={scroll} className="version-board">
            <CameraContext value={camera}>
              <FrameModeContext value={null}>
                <TextEditContext value={null}>
                  <div inert ref={scene} className="version-scene">
                    {board && <NodeLayer project={snapshot.project} boardId={board.id} />}
                  </div>
                </TextEditContext>
              </FrameModeContext>
            </CameraContext>
          </Scroll>
        </Stack>
      </SubdocPoolContext>
    </ProjectDocIdContext>
  );
}
export type PreviewTarget = { id: string; name: string };
export function VersionPreview({
  path,
  projectId,
  target,
  exit,
  actions,
}: {
  path: string;
  projectId: string;
  target: PreviewTarget;
  exit: () => void;
  actions?: React.ReactNode;
}) {
  const t = useT(),
    message = useErrorMessage();
  const exitButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    exitButton.current?.focus();
  }, []);
  const { resource, reload } = useApiResource(path + "/" + target.id + "/state", stateSchema);
  return (
    <Stack className="version-preview">
      <HStack className="version-preview-bar">
        <Icon name="eye" />
        <Text variant="title">{target.name}</Text>
        <Text>{t("versions.readonly")}</Text>
        <Spacer />
        <Button ref={exitButton} size="sm" variant="ghost" onClick={exit}>
          {t("versions.exit")}
        </Button>
        {actions}
      </HStack>
      {resource.status === "ready" ? (
        <HStack className="version-comparison">
          <SnapshotBoard state={resource.data} projectId={projectId} />
          <Stack>
            <Text variant="label">{t("versions.differences")}</Text>
            {resource.data.differences.length === 0 ? (
              <Text tone="muted">{t("versions.unchanged")}</Text>
            ) : (
              <List role="list">
                {resource.data.differences.map(({ id, name, kind, change }) => (
                  <Stack key={id} role="listitem" className="version-difference">
                    <HStack>
                      <Badge
                        tone={
                          change === "added"
                            ? "success"
                            : change === "removed"
                              ? "danger"
                              : "accent"
                        }
                      >
                        {t(`versions.${change}`)}
                      </Badge>
                      <Text tone="muted">{t(`versions.${kind}`)}</Text>
                    </HStack>
                    <Text>{name}</Text>
                  </Stack>
                ))}
              </List>
            )}
          </Stack>
        </HStack>
      ) : resource.status === "loading" ? (
        <Text role="status">{t("auth.loading")}</Text>
      ) : (
        <Text role="alert">
          {message(resource.error)} <Button onClick={reload}>{t("editor.retry")}</Button>
        </Text>
      )}
    </Stack>
  );
}
