import { FontFace } from "@virta/schema";
import { defaultFontFamily, editFontFace, readFontFaces } from "@virta/schema/ops";
import { generateFontFaces } from "@virta/tokens";
import { useAssetResolver } from "../../canvas/frame/useAssetResolver";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { useAssetUrl } from "../../panels/left/assets/AssetThumb";
import { useLeftPanel } from "../../panels/left/left-context";
import { Badge, Field, Icon, Select } from "../../ui";
import type { Asset } from "../../panels/left/assets/assets-api";
import type { ProjectDocAccessor } from "@virta/schema";

export function useFontFaces(project: ProjectDocAccessor | null) {
  return (
    useYValue(
      project?.library.record("fonts")?.y ?? project?.library.y ?? null,
      () => (project ? readFontFaces(project) : []),
      (a, b) => JSON.stringify(a) === JSON.stringify(b),
    ) ?? []
  );
}

export function FamilyPicker({
  project,
  disabled,
  onPick,
}: {
  project: ProjectDocAccessor | null;
  disabled: boolean;
  onPick: (family: string) => void;
}) {
  const t = useT("common");
  const names = [...new Set(useFontFaces(project).map((face) => face.family))];
  if (!names.length) return null;
  return (
    <Select
      aria-label={t("assets.fonts.families")}
      value=""
      disabled={disabled}
      onChange={(event) => onPick(JSON.stringify(event.target.value))}
    >
      <option value="" disabled>
        {t("assets.fonts.families")}
      </option>
      {names.map((name) => (
        <option key={name}>{name}</option>
      ))}
    </Select>
  );
}

function SpecimenRow({ face }: { face: ReturnType<typeof readFontFaces>[number] }) {
  const t = useT("common");
  const { store } = useAssetResolver();
  const url = useAssetUrl(store, face.id);
  const family = `specimen-${face.id}`;
  return (
    <div className="as-specimen-row">
      {url && <style>{generateFontFaces([{ ...face, family }], () => url)}</style>}
      <span className="v-micro">{face.weight}</span>
      <span style={{ fontFamily: family, fontWeight: face.weight, fontStyle: face.style }}>
        {t("assets.fonts.sample")}
      </span>
    </div>
  );
}

export function FontSpecimen({ asset }: { asset: Asset }) {
  const project = useLeftPanel()?.project ?? null;
  const faces = useFontFaces(project);
  const family = faces.find((f) => f.id === asset.id)?.family;
  const t = useT("common");
  return (
    <div className="as-specimen">
      {family
        ? faces.filter((f) => f.family === family).map((f) => <SpecimenRow key={f.id} face={f} />)
        : t("assets.fontSample")}
    </div>
  );
}

/** The rules as multi-line CSS for display: one declaration per line. */
function prettyFontFaces(css: string): string {
  return css
    .replace(/\{\s*/g, "{\n  ")
    .replace(/;\s*(?=\S)/g, ";\n  ")
    .replace(/;?\s*\}/g, ";\n}")
    .replace(/\}\s*(?=@)/g, "}\n\n");
}

export function FontsManager({ asset, editable }: { asset: Asset; editable: boolean }) {
  const t = useT("common");
  const project = useLeftPanel()?.project ?? null;
  const faces = useFontFaces(project);
  if (!project) return null;
  const face = faces.find((f) => f.id === asset.id);
  const family = face?.family ?? defaultFontFamily(asset.name);
  const save = (patch: Partial<Pick<FontFace, "family" | "weight" | "style">>) => {
    if (editable) editFontFace(project, asset.id, family, patch, "user");
  };
  return (
    <section className="as-sec" aria-label={t("assets.fonts.family")}>
      <h3 className="as-h">{t("assets.fonts.family")}</h3>
      <div className="as-famrow">
        <b style={{ fontFamily: `"${family}", Georgia, serif` }}>{family}</b>
        {face && (
          <Badge tone="success">
            <Icon name="check" size="sm" />
            {t("assets.fonts.available")}
          </Badge>
        )}
      </div>
      <div className="as-fontform">
        <Field
          key={family}
          aria-label={t("assets.fonts.family")}
          pre={t("assets.fonts.family")}
          disabled={!editable}
          defaultValue={family}
          onBlur={(event) => {
            const result = FontFace.shape.family.safeParse(event.target.value);
            if (result.success) save({ family: result.data });
            else event.target.value = family;
          }}
        />
        <Field
          key={face?.weight}
          aria-label={t("assets.fonts.weight")}
          pre={t("assets.fonts.weight")}
          type="number"
          min={1}
          max={1000}
          disabled={!editable}
          defaultValue={face?.weight ?? 400}
          onBlur={(event) => {
            const result = FontFace.shape.weight.safeParse(event.target.valueAsNumber);
            if (result.success) save({ weight: result.data });
            else event.target.value = String(face?.weight ?? 400);
          }}
        />
        <Select
          aria-label={t("assets.fonts.style")}
          disabled={!editable}
          value={face?.style ?? FontFace.shape.style.options[0]}
          onChange={(event) => save({ style: FontFace.shape.style.parse(event.target.value) })}
        >
          {FontFace.shape.style.options.map((style) => (
            <option key={style} value={style}>
              {t(`assets.fonts.${style}`)}
            </option>
          ))}
        </Select>
      </div>
      {face && (
        <>
          <pre className="as-font-code v-mono">
            {prettyFontFaces(
              generateFontFaces(
                faces.filter((f) => f.family === family),
                (ref) => ref,
              ),
            )}
          </pre>
          <p className="v-micro">{t("assets.fonts.help")}</p>
        </>
      )}
    </section>
  );
}
