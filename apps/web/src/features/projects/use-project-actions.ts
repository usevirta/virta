import { can } from "@virta/schema";
import { useMemo } from "react";
import { useApi } from "../../app/api-context";
import { useT } from "../../i18n/hooks";
import { useToast } from "../../ui";
import { ProjectSchema, type Project } from "./project-schemas";

/** Renaming and archiving follow the rule that lets a role create projects. */
export function canManageProject(project: Project): boolean {
  return can(project.role, "createProject");
}

export type ProjectActions = {
  create: (workspaceId: string, name: string) => Promise<Project>;
  rename: (project: Project, name: string) => Promise<Project>;
  /** Archives the project and offers an undo toast; `onChanged` runs after every change. */
  archive: (project: Project) => Promise<void>;
  unarchive: (project: Project) => Promise<void>;
};

/**
 * Project mutations shared by the project list and the project page. Nothing is applied before
 * the server answers; `onChanged` lets the caller refetch.
 */
export function useProjectActions(onChanged: () => void): ProjectActions {
  const api = useApi();
  const t = useT("common");
  const toast = useToast();

  return useMemo(() => {
    async function unarchive(project: Project): Promise<void> {
      await api.json("POST", `/projects/${project.id}/unarchive`, ProjectSchema);
      onChanged();
      toast({ message: t("projects.restored", { name: project.name }), icon: "checkCircle" });
    }

    return {
      create: async (workspaceId, name) => {
        const created = await api.json(
          "POST",
          `/workspaces/${workspaceId}/projects`,
          ProjectSchema,
          {
            name,
          },
        );
        onChanged();
        return created;
      },
      rename: async (project, name) => {
        const renamed = await api.json("PATCH", `/projects/${project.id}`, ProjectSchema, { name });
        onChanged();
        toast({ message: t("projects.renamed"), icon: "check" });
        return renamed;
      },
      archive: async (project) => {
        await api.json("POST", `/projects/${project.id}/archive`, ProjectSchema);
        onChanged();
        toast({
          message: t("projects.archived", { name: project.name }),
          icon: "folder",
          action: {
            label: t("actions.undo"),
            onClick: () => {
              unarchive(project).catch(() => {
                toast({ message: t("projects.undoFailed"), icon: "error" });
              });
            },
          },
        });
      },
      unarchive,
    };
  }, [api, t, toast, onChanged]);
}
