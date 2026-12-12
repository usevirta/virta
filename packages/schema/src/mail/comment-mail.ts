import i18next from "i18next";
import { DEFAULT_LOCALE, isLocale } from "../locales";
import en from "./en.json";
import { escapeHtml } from "./html";
import it from "./it.json";
import type { OutgoingMail } from "./index";

export const commentMailCatalogs = { en, it };
const translator = i18next.createInstance();
void translator.init({
  initAsync: false,
  fallbackLng: DEFAULT_LOCALE,
  resources: { en: { translation: en }, it: { translation: it } },
  interpolation: { escapeValue: false },
});
export type MailThread = {
  projectId: string;
  projectName: string;
  threadId: string;
  count: number;
};
export function renderCommentMail(
  to: string,
  locale: string | null,
  webUrl: string,
  kind: "mention" | "reply" | "digest",
  threads: MailThread[],
): OutgoingMail {
  const first = threads[0];
  if (!first) throw new Error("Missing mail thread");
  const lang = isLocale(locale) ? locale : DEFAULT_LOCALE;
  const t = translator.getFixedT(lang);
  const subject = t(
    kind === "mention" ? "mention.subject" : kind === "reply" ? "comment.reply" : "comment.digest",
    { count: 1, project: first.projectName },
  );
  const links = threads.map((thread) => {
    const url = new URL(`/p/${thread.projectId}`, webUrl);
    url.searchParams.set("thread", thread.threadId);
    const label =
      kind === "digest"
        ? t("comment.line", { project: thread.projectName, count: thread.count })
        : t("comment.open");
    return { href: url.href, label };
  });
  const signature = t("common.signature");
  return {
    to,
    subject,
    text: [subject, ...links.map((link) => `${link.label}: ${link.href}`), signature].join("\n\n"),
    html: `<!doctype html><html lang="${lang}"><body><p>${escapeHtml(subject)}</p>${links.map((link) => `<p><a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a></p>`).join("")}<p>${escapeHtml(signature)}</p></body></html>`,
  };
}
