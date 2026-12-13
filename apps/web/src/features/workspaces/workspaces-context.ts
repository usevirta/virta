import { createContext, useContext } from "react";
import type { Workspace } from "./workspace-schemas";

export type WorkspacesContextValue = {
  workspaces: readonly Workspace[];
  reload?: () => void;
  /** Creates a workspace (the caller becomes its admin) and adds it to the list. */
  create: (name: string) => Promise<Workspace>;
  rename: (workspace: Workspace, name: string) => Promise<Workspace>;
};

export const WorkspacesContext = createContext<WorkspacesContextValue | null>(null);

export function useWorkspaces(): WorkspacesContextValue {
  const value = useContext(WorkspacesContext);
  if (!value) throw new Error("useWorkspaces must be used inside a WorkspacesProvider");
  return value;
}
