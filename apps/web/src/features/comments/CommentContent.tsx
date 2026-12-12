import { useT } from "../../i18n/hooks";
import { useProjectAssets } from "../../panels/left/assets/assets-store";
import { useAssetUrl } from "../../panels/left/assets/AssetThumb";
import type { Inline } from "./body";

function Attachment({ id }: { id: string }) {
  const assets = useProjectAssets();
  const url = useAssetUrl(assets?.previews ?? null, id);
  const t = useT();
  return url ? (
    <img className="cm-image" src={url} alt={t("thread.image")} />
  ) : (
    <span>{t("thread.image")}</span>
  );
}
export function CommentContent({ nodes, name }: { nodes: Inline[]; name: (id: string) => string }) {
  return (
    <div className="cm-body">
      {nodes.map((node, i) => {
        if (node.type === "mention")
          return (
            <strong className="cm-mention" key={i}>
              {"@" + name(node.userId)}
            </strong>
          );
        if (node.type === "image") return <Attachment key={i} id={node.assetId} />;
        const content =
          node.marks?.reduce<React.ReactNode>(
            (child, mark) =>
              mark === "bold" ? (
                <strong>{child}</strong>
              ) : mark === "italic" ? (
                <em>{child}</em>
              ) : (
                <code>{child}</code>
              ),
            node.text,
          ) ?? node.text;
        return node.href ? (
          <a key={i} href={node.href} target="_blank" rel="noopener noreferrer">
            {content}
          </a>
        ) : (
          <span key={i}>{content}</span>
        );
      })}
    </div>
  );
}
