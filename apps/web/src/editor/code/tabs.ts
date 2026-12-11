import type { PageSourceField } from "@virta/schema";

/** One tab of the code editor: a page source field and how Monaco reads it (04 · Code editor). */
export type CodeTab = {
  id: PageSourceField;
  /** Monaco language id. */
  language: "html" | "css" | "javascript";
  /** Key under `code.tabs` in the common catalog. */
  labelKey: "html" | "css" | "js" | "managedCss";
};

/** The large code editor (drawer), opened from the Code tab and from page warnings. */
export const CODE_DRAWER = "code.editor";

const HTML_TAB: CodeTab = { id: "html", language: "html", labelKey: "html" };

export const CODE_TABS: readonly CodeTab[] = [
  HTML_TAB,
  { id: "css", language: "css", labelKey: "css" },
  { id: "js", language: "javascript", labelKey: "js" },
  { id: "managedCss", language: "css", labelKey: "managedCss" },
];

export function codeTab(id: PageSourceField): CodeTab {
  return CODE_TABS.find((tab) => tab.id === id) ?? HTML_TAB;
}

export function isCodeTabId(value: unknown): value is PageSourceField {
  return CODE_TABS.some((tab) => tab.id === value);
}
