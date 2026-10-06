import { Link } from "react-router";
import { useFormat, useT } from "../../i18n/hooks";
import { Badge, Button, Card, Icon, Menu, Text, type MenuEntry } from "../../ui";
import { projectPath, type Project } from "./project-schemas";
import { canManageProject } from "./use-project-actions";
import "./projects.css";

export type ProjectCardProps = {
  project: Project;
  onRename: (project: Project) => void;
  onArchive: (project: Project) => void;
  onUnarchive: (project: Project) => void;
};

/** One project of the list: the whole card opens it, the menu holds rename and archive. */
export function ProjectCard({ project, onRename, onArchive, onUnarchive }: ProjectCardProps) {
  const t = useT("common");
  const format = useFormat();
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

  return (
    <Card className={archived ? "proj-card is-archived" : "proj-card"}>
      <div className="proj-card__media" aria-hidden="true">
        <Icon name="board" size="lg" />
      </div>
      <div className="proj-card__body">
        <div className="proj-card__row">
          <h3 className="proj-card__name">
            <Link to={projectPath(project.id)} className="proj-card__link">
              <Text ellipsis>{project.name}</Text>
            </Link>
          </h3>
          {archived ? <Badge>{t("projects.archivedBadge")}</Badge> : null}
        </div>
        <p className="proj-card__meta">
          {t("projects.createdOn", { date: format.date(new Date(project.createdAt)) })}
        </p>
      </div>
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
    </Card>
  );
}
