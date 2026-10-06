import { useEditShortcuts } from "./use-edit-shortcuts";

/** Mounts the edit shortcuts of an open board; it renders nothing. */
export function EditShortcuts(props: Parameters<typeof useEditShortcuts>[0]) {
  useEditShortcuts(props);
  return null;
}
