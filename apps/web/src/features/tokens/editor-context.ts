import { createContext, useContext } from "react";
import type { LinkedTokenSet } from "../../canvas/frame/linked-libraries";
import type { ProjectDocAccessor, TokenSet, VarId } from "@virta/schema";
import type { TokenDependents, VariableEntry } from "@virta/tokens";

export type ForceDelete = {
  /** What is being deleted, shown in the confirmation. */
  name: string;
  /** Repeats the deletion, replacing references by the literal values. */
  force: () => void;
};

export type RunOptions = {
  /** Offered when the operation fails because other variables or styles reference the target. */
  onDependents?: (dependents: TokenDependents) => ForceDelete;
};

export type EditorValue = {
  project: ProjectDocAccessor;
  /** The project's own tokens, which the editor edits. */
  tokens: TokenSet;
  /** The project's tokens with the linked libraries' ones (`mergeTokenSets`), for resolving. */
  all: TokenSet;
  /** Linked libraries' published tokens (M5-14): read-only, alias targets of project variables. */
  linked: readonly LinkedTokenSet[];
  /** Variables of `all` by id. */
  index: ReadonlyMap<VarId, VariableEntry>;
  /** Viewers and locked sessions read the table without editing it. */
  readOnly: boolean;
  /** Runs an operation as a user edit; failures become a localized message. Returns success. */
  run: (op: () => void, options?: RunOptions) => boolean;
  /** Shows a localized message in the editor's alert area. */
  fail: (key: string) => void;
};

export const EditorContext = createContext<EditorValue | null>(null);

export function useEditor(): EditorValue {
  const value = useContext(EditorContext);
  if (!value) throw new Error("useEditor must be used inside the tokens editor");
  return value;
}
