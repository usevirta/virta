import { useCallback } from "react";
import { useT } from "../../i18n/hooks";
import type { EmailField, EmailRuleId } from "@virta/render/email-lint";

export type EmailRuleText = { title: string; detail: string; ok: string };

/** What a check is called, why it matters and its passed label, in the active locale. */
export function useEmailRuleText(): (rule: EmailRuleId) => EmailRuleText {
  const t = useT("common");
  return useCallback(
    (rule: EmailRuleId) => {
      switch (rule) {
        case "javascript":
          return {
            title: t("emailLint.rules.javascript.title"),
            detail: t("emailLint.rules.javascript.detail"),
            ok: t("emailLint.rules.javascript.ok"),
          };
        case "custom-element":
          return {
            title: t("emailLint.rules.customElement.title"),
            detail: t("emailLint.rules.customElement.detail"),
            ok: t("emailLint.rules.customElement.ok"),
          };
        case "grid":
          return {
            title: t("emailLint.rules.grid.title"),
            detail: t("emailLint.rules.grid.detail"),
            ok: t("emailLint.rules.grid.ok"),
          };
        case "position":
          return {
            title: t("emailLint.rules.position.title"),
            detail: t("emailLint.rules.position.detail"),
            ok: t("emailLint.rules.position.ok"),
          };
        case "float":
          return {
            title: t("emailLint.rules.float.title"),
            detail: t("emailLint.rules.float.detail"),
            ok: t("emailLint.rules.float.ok"),
          };
        case "flex-gap":
          return {
            title: t("emailLint.rules.flexGap.title"),
            detail: t("emailLint.rules.flexGap.detail"),
            ok: t("emailLint.rules.flexGap.ok"),
          };
        case "custom-property":
          return {
            title: t("emailLint.rules.customProperty.title"),
            detail: t("emailLint.rules.customProperty.detail"),
            ok: t("emailLint.rules.customProperty.ok"),
          };
        case "unresolved-variable":
          return {
            title: t("emailLint.rules.unresolvedVariable.title"),
            detail: t("emailLint.rules.unresolvedVariable.detail"),
            ok: t("emailLint.rules.unresolvedVariable.ok"),
          };
        case "color-mix":
          return {
            title: t("emailLint.rules.colorMix.title"),
            detail: t("emailLint.rules.colorMix.detail"),
            ok: t("emailLint.rules.colorMix.ok"),
          };
        case "web-font":
          return {
            title: t("emailLint.rules.webFont.title"),
            detail: t("emailLint.rules.webFont.detail"),
            ok: t("emailLint.rules.webFont.ok"),
          };
      }
    },
    [t],
  );
}

/** The code editor tab a field is shown in. */
export function useFieldLabel(): (field: EmailField) => string {
  const t = useT("common");
  return useCallback(
    (field: EmailField) => {
      switch (field) {
        case "html":
          return t("code.tabs.html");
        case "css":
          return t("code.tabs.css");
        case "js":
          return t("code.tabs.js");
        case "managedCss":
          return t("code.tabs.managedCss");
      }
    },
    [t],
  );
}
