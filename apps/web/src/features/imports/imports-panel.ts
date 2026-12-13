/** Id of the external imports dialog (features/imports/ImportsPanel.tsx). */
export const IMPORTS_PANEL = "imports.manage";

export type ImportsTab = "css" | "tailwind" | "esm" | "git";
export type ImportsParams = { tab?: ImportsTab };
