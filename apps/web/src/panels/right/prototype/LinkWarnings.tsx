import { isInternalLink } from "@virta/runtime/protocol";
import { Vid, type BoardId, type Flow, type NodeId, type ProjectDocAccessor } from "@virta/schema";
import { createFlow, readFlows } from "@virta/schema/ops";
import { useMemo, useState } from "react";
import { usePageSource } from "../../../collab/usePageSource";
import { useYValue } from "../../../collab/useYValue";
import { useT } from "../../../i18n/hooks";
import { Button, Icon, Section, Select } from "../../../ui";
import { useFrameOptions } from "./frame-options";
import { matchLink } from "./link-match";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  frameId: NodeId;
  outgoing: readonly Flow[];
  readOnly: boolean;
};
function anchors(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  return Array.from(template.content.querySelectorAll("a[href]")).flatMap((el) => {
    const href = el.getAttribute("href") ?? "";
    const vid = Vid.safeParse(el.getAttribute("data-vid"));
    if (!isInternalLink(href) || !vid.success) return [];
    const ancestors: string[] = [];
    for (let node: Element | null = el; node; node = node.parentElement) {
      const id = node.getAttribute("data-vid");
      if (id) ancestors.push(id);
    }
    return [{ vid: vid.data, href, ancestors, label: el.textContent.trim() || href || vid.data }];
  });
}
export function LinkWarnings({ project, boardId, frameId, outgoing, readOnly }: Props) {
  const t = useT("common");
  const frames = useFrameOptions(project, boardId);
  const { source } = usePageSource(frames.find((f) => f.id === frameId)?.sourceDocId ?? null);
  const htmlText = source?.text("html");
  const html = useYValue(htmlText ?? null, () => htmlText?.toJSON()) ?? "";
  const links = useMemo(() => anchors(html), [html]);
  const [choosing, setChoosing] = useState<Vid | null>(null);
  const uncovered = links.filter(
    (link) => !outgoing.some((f) => f.trigger === "click" && link.ancestors.includes(f.from.vid)),
  );
  if (!uncovered.length) return null;
  return (
    <Section title={t("prototype.links.unlinked")} aria-label={t("prototype.links.unlinked")}>
      {uncovered.map((link) => {
        const match = matchLink(link.href, frames);
        function convert(id: NodeId) {
          if (
            readOnly ||
            !frames.some((f) => f.id === id) ||
            readFlows(project, boardId).some(
              (f) =>
                f.from.frameId === frameId &&
                f.trigger === "click" &&
                link.ancestors.includes(f.from.vid),
            )
          )
            return;
          createFlow(project, boardId, { from: { frameId, vid: link.vid }, to: { frameId: id } });
          setChoosing(null);
        }
        return (
          <div key={link.vid} className="pp-link-warning">
            <Icon name="link" size="sm" />
            <span className="v-ellipsis" title={link.href}>
              {link.label}
            </span>
            {choosing === link.vid ? (
              <Select
                size="sm"
                disabled={readOnly}
                aria-label={t("prototype.flow.destination")}
                value=""
                onChange={(e) => {
                  const frame = frames.find((f) => f.id === e.target.value);
                  if (frame) convert(frame.id);
                }}
              >
                <option value="">{t("prototype.flow.destination")}</option>
                {frames.map((f) => (
                  <option key={f.id} value={f.id}>
                    {t("prototype.flow.frameOption", {
                      page: f.pageName || t("prototype.untitledFrame"),
                      frame: f.frameName || f.pageName,
                      id: f.id,
                    })}
                  </option>
                ))}
              </Select>
            ) : (
              <Button
                size="sm"
                disabled={readOnly}
                onClick={() => (match ? convert(match.id) : setChoosing(link.vid))}
              >
                {t("prototype.links.convert")}
              </Button>
            )}
          </div>
        );
      })}
    </Section>
  );
}
