import { useState } from "react";
import { Link } from "react-router";
import { z } from "zod";
import { initialsOf } from "../../app/layout/initials";
import { useApiResource } from "../../app/use-api-resource";
import { formatRelativeTime } from "../../i18n/format";
import { useLocale, useT } from "../../i18n/hooks";
import { nameColor } from "../../locks/holder";
import {
  Avatar,
  AvatarStack,
  Badge,
  Button,
  Card,
  Icon,
  Menu,
  Text,
  type MenuEntry,
} from "../../ui";
import { projectPath, type HomeProject, type Project } from "./project-schemas";
import { canManageProject } from "./use-project-actions";
import "./projects.css";

export type ProjectCardProps = {
  project: HomeProject;
  list: boolean;
  onStar: (project: HomeProject) => Promise<void>;
  onRename: (project: Project) => void;
  onArchive: (project: Project) => void;
  onUnarchive: (project: Project) => void;
};

/** One project of the list: the whole card opens it, the menu holds rename and archive. */
export function ProjectCard({
  project,
  list,
  onStar,
  onRename,
  onArchive,
  onUnarchive,
}: ProjectCardProps) {
  const t = useT("common");
  const { locale } = useLocale();
  const [saving, setSaving] = useState(false);
  const archived = project.archivedAt !== null;
  const manage = canManageProject(project);

  const items: MenuEntry[] = [
    {
      label: t("projects.rename"),
      icon: "type",
      disabled: !manage || archived,
      onSelect: () => onRename(project),
    },
    { separator: true },
    archived
      ? {
          label: t("projects.restore"),
          icon: "replay",
          disabled: !manage,
          onSelect: () => onUnarchive(project),
        }
      : {
          label: t("projects.archive"),
          icon: "folder",
          disabled: !manage,
          onSelect: () => onArchive(project),
        },
  ];

  const menu = (
    <Menu
      items={items}
      placement="bottom-end"
      aria-label={t("projects.actionsFor", { name: project.name })}
      trigger={
        <Button
          icon
          variant="ghost"
          size="sm"
          className="proj-card__more"
          aria-label={t("projects.actionsFor", { name: project.name })}
        >
          <Icon name="more" />
        </Button>
      }
    />
  );
  const star = (
    <Button
      icon
      size="sm"
      variant="ghost"
      className="proj-card__star"
      aria-label={project.starred ? t("projects.unstar") : t("projects.star")}
      tip={project.starred ? t("projects.unstar") : t("projects.star")}
      aria-pressed={project.starred}
      disabled={saving}
      onClick={() => {
        setSaving(true);
        void onStar(project).finally(() => setSaving(false));
      }}
    >
      <Icon name="star" />
    </Button>
  );
  const name = (
    <h3 className="proj-card__name">
      <Link to={projectPath(project.id)} className="proj-card__link">
        <Text ellipsis>{project.name}</Text>
      </Link>
    </h3>
  );
  const flags = (
    <div className="proj-card__flags">
      {archived && <Badge>{t("projects.archivedBadge")}</Badge>}
      {project.restricted && (
        <Badge tone="warning" title={t("projects.restrictedHint")}>
          <Icon name="lock" />
          {t("projects.restricted")}
        </Badge>
      )}
      {project.guestCount > 0 && (
        <Badge tone="flow">
          <Icon name="user" />
          {t("projects.guestsCount", { count: project.guestCount })}
        </Badge>
      )}
    </div>
  );
  const people = project.editors.length ? (
    <AvatarStack aria-label={t("projects.people")}>
      {project.editors.map(({ id, name }) => (
        <Avatar
          key={id}
          size="sm"
          name={name}
          title={name}
          initials={initialsOf(name, "")}
          color={nameColor(name)}
        />
      ))}
    </AvatarStack>
  ) : null;
  const when = formatRelativeTime(project.editedAt ?? project.createdAt, locale);
  if (list)
    return (
      <tr className="proj-row">
        <td>
          <div className="proj-row__name">
            <ProjectCover project={project} />
            <div>
              {name}
              {flags}
            </div>
            {star}
          </div>
        </td>
        <td>{people}</td>
        <td>{when}</td>
        <td>{project.frameCount}</td>
        <td>{menu}</td>
      </tr>
    );
  return (
    <Card className={archived ? "proj-card is-archived" : "proj-card"}>
      <ProjectCover project={project} />
      {star}
      {menu}
      <div className="proj-card__body">
        <div className="proj-card__row">
          {name}
          {people}
        </div>
        <p className="proj-card__meta">
          {t("projects.editedWhen", { when })} ·{" "}
          {t("projects.frameCount", { count: project.frameCount })}
        </p>
        {flags}
      </div>
    </Card>
  );
}

const Thumbnail = z.object({ url: z.url({ protocol: /^https?$/ }).nullable() });
export function ProjectCover({ project }: { project: HomeProject }) {
  const { resource } = useApiResource(
    project.coverFrameId && !project.archivedAt
      ? `/projects/${project.id}/frames/${encodeURIComponent(project.coverFrameId)}/thumbnail`
      : null,
    Thumbnail,
  );
  const [failed, setFailed] = useState<string | null>(null);
  const url = resource.status === "ready" ? resource.data.url : null;
  return (
    <div className="proj-card__media" aria-hidden="true">
      {url && url !== failed ? (
        <img src={url} alt="" onError={() => setFailed(url)} />
      ) : (
        <Icon name="board" size="lg" />
      )}
    </div>
  );
}
