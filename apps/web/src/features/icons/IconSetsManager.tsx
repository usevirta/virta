import { AssetId, newId, transact, type IconSet, type ProjectDocAccessor } from "@virta/schema";
import { useRef, useState } from "react";
import { useT } from "../../i18n/hooks";
import { useAssetUrl } from "../../panels/left/assets/AssetThumb";
import { UploadRows } from "../../panels/left/assets/UploadRows";
import { useUpload } from "../../panels/left/assets/useUpload";
import { Button, Field, Icon, Row, RowLabel, Section } from "../../ui";
import type { ProjectAssets } from "../../panels/left/assets/assets-store";

function validName(value: string) {
  return value.trim().length > 0 && !/[/<>"']/.test(value);
}

function IconTile({
  name,
  id,
  assets,
  onRemove,
}: {
  name: string;
  id: string;
  assets: ProjectAssets;
  onRemove: () => void;
}) {
  const t = useT("common");
  const url = useAssetUrl(assets.thumbs, id);
  return (
    <div className="as-icon-tile">
      {url && <img src={url} alt="" />}
      <span className="v-ellipsis" title={name}>
        {name}
      </span>
      {assets.canEdit && (
        <Button
          variant="ghost"
          size="sm"
          icon
          aria-label={t("assets.sets.removeIcon", { name })}
          onClick={onRemove}
        >
          <Icon name="close" />
        </Button>
      )}
    </div>
  );
}

function SetDetails({
  project,
  set,
  assets,
  sets,
}: {
  project: ProjectDocAccessor;
  set: IconSet;
  assets: ProjectAssets;
  sets: IconSet[];
}) {
  const t = useT("common");
  const fileInput = useRef<HTMLInputElement>(null);
  const { upload, uploads, dismiss, cancel } = useUpload(assets, "icon");
  const [draft, setDraft] = useState<string | null>(null);
  const name = (draft ?? set.name).trim();
  const records = project.library.record("iconSets");
  const add = async (files: File[]) => {
    const results = await upload(files);
    const icons = records?.at(set.id)?.record("icons");
    if (!icons) return;
    transact(project.doc, "user", () => {
      results.forEach((asset, i) => {
        if (!asset || asset.mime !== "image/svg+xml") return;
        const base =
          (files[i]?.name ?? asset.name)
            .replace(/\.svg$/i, "")
            .replace(/[^\p{L}\p{N}_.-]+/gu, "-") || "icon";
        let key = base;
        let suffix = 2;
        while (icons.has(key)) key = `${base}-${suffix++}`;
        icons.set(key, AssetId.parse(asset.id), "user");
      });
    });
  };
  return (
    <Section title={set.name}>
      {assets.canEdit && (
        <>
          <div className="as-refrow">
            <Field
              aria-label={t("assets.sets.name")}
              value={draft ?? set.name}
              onChange={(event) => setDraft(event.target.value)}
            />
            <Button
              size="sm"
              disabled={name === set.name || !validName(name) || sets.some((s) => s.name === name)}
              onClick={() => {
                records?.at(set.id)?.set("name", name, "user");
                setDraft(null);
              }}
            >
              {t("assets.sets.rename")}
            </Button>
            <Button size="sm" variant="danger" onClick={() => records?.delete(set.id, "user")}>
              {t("assets.sets.delete")}
            </Button>
          </div>
          <Button size="sm" onClick={() => fileInput.current?.click()}>
            <Icon name="upload" />
            {t("assets.sets.upload")}
          </Button>
          <input
            hidden
            ref={fileInput}
            type="file"
            multiple
            accept=".svg,image/svg+xml"
            aria-label={t("assets.sets.upload")}
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              void add(files);
            }}
          />
        </>
      )}
      <UploadRows uploads={uploads} onCancel={cancel} onDismiss={dismiss} />
      <div className="as-grid">
        {Object.entries(set.icons).map(([key, id]) => (
          <IconTile
            key={key}
            assets={assets}
            id={id}
            name={key}
            onRemove={() => records?.at(set.id)?.record("icons")?.delete(key, "user")}
          />
        ))}
      </div>
    </Section>
  );
}

export function IconSetsManager({
  assets,
  project,
  sets,
  query,
  initialSet,
}: {
  assets: ProjectAssets;
  project: ProjectDocAccessor;
  sets: IconSet[];
  query: string;
  initialSet?: string | undefined;
}) {
  const [draft, setDraft] = useState("");
  const [selected, select] = useState(initialSet ?? "");
  const t = useT("common");
  const name = draft.trim();
  const shown = sets.filter(
    (set) =>
      set.name.toLowerCase().includes(query) ||
      Object.keys(set.icons).some((key) => key.toLowerCase().includes(query)),
  );
  return (
    <Section title={t("assets.sets.title")}>
      {assets.canEdit && (
        <div className="as-refrow">
          <Field
            aria-label={t("assets.sets.name")}
            placeholder={t("assets.sets.name")}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button
            disabled={!validName(name) || sets.some((s) => s.name === name)}
            onClick={() => {
              const id = newId<"IconSetId">();
              project.library.record("iconSets")?.set(id, { id, name, icons: {} }, "user");
              setDraft("");
              select(id);
            }}
          >
            {t("assets.sets.create")}
          </Button>
        </div>
      )}
      {shown.map((set) => (
        <div key={set.id}>
          <Row
            as="button"
            icon="star"
            aria-expanded={set.id === selected}
            onClick={() => select(selected === set.id ? "" : set.id)}
          >
            <RowLabel>{set.name}</RowLabel>
          </Row>
          {set.id === selected && (
            <SetDetails project={project} set={set} sets={sets} assets={assets} />
          )}
        </div>
      ))}
    </Section>
  );
}
