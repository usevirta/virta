import { DEFAULT_LOCALE, isLocale, SUPPORTED_LOCALES, type Locale } from "@virta/schema/locales";
import i18next, { type BackendModule, type i18n } from "i18next";
import { initReactI18next } from "react-i18next";

export { DEFAULT_LOCALE, SUPPORTED_LOCALES, type Locale };

export const NAMESPACES = ["common", "errors", "tokens", "ui"] as const;
export type Namespace = (typeof NAMESPACES)[number];

export const LOCALE_STORAGE_KEY = "virta.locale";

type Catalog = { default: Record<string, unknown> };
const catalogs = import.meta.glob<Catalog>("./locales/*/*.json");

/** Loads each namespace catalog on demand, one chunk per language and namespace. */
const catalogBackend: BackendModule = {
  type: "backend",
  init() {},
  read(language, namespace, callback) {
    const load = catalogs[`./locales/${language}/${namespace}.json`];
    if (!load) {
      callback(new Error(`Missing catalog ${language}/${namespace}`), null);
      return;
    }
    load().then(
      (module) => {
        callback(null, module.default);
      },
      (error: unknown) => {
        callback(error instanceof Error ? error : new Error(String(error)), null);
      },
    );
  },
};

function readStoredLocale(): Locale | null {
  try {
    const stored = globalThis.localStorage?.getItem(LOCALE_STORAGE_KEY);
    return isLocale(stored) ? stored : null;
  } catch {
    return null;
  }
}

function writeStoredLocale(locale: Locale): void {
  try {
    globalThis.localStorage?.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Storage can be unavailable (private mode, blocked site data); the choice then lasts for the session.
  }
}

export type LocaleSources = {
  user?: string | null;
  stored?: string | null;
  browser?: readonly string[];
};

/** Resolution order: user preference, stored choice, browser language, then the default. */
export function resolveLocale({ user, stored, browser = [] }: LocaleSources): Locale {
  if (isLocale(user)) return user;
  if (isLocale(stored)) return stored;
  for (const language of browser) {
    const primary = language.toLowerCase().split("-")[0];
    if (isLocale(primary)) return primary;
  }
  return DEFAULT_LOCALE;
}

/**
 * Creates a configured i18next instance. The shared app instance is built from this;
 * tests create their own to stay isolated.
 */
export async function createI18n(language: Locale): Promise<i18n> {
  const instance = i18next.createInstance();
  await instance
    .use(catalogBackend)
    .use(initReactI18next)
    .init({
      lng: language,
      fallbackLng: DEFAULT_LOCALE,
      supportedLngs: [...SUPPORTED_LOCALES],
      ns: ["common", "ui"],
      defaultNS: "common",
      interpolation: { escapeValue: false },
      react: { useSuspense: false },
    });
  return instance;
}

function applyDocumentLanguage(locale: string): void {
  if (typeof document !== "undefined") document.documentElement.lang = locale;
}

let userLocale: Locale | null = null;
let persister: ((locale: Locale) => void | Promise<void>) | null = null;
let instance: i18n | null = null;

/** The shared instance; call `initI18n` before rendering. */
export function getI18n(): i18n {
  if (!instance) throw new Error("i18n is not initialised");
  return instance;
}

export async function initI18n(): Promise<i18n> {
  if (instance) return instance;
  const created = await createI18n(
    resolveLocale({
      user: userLocale,
      stored: readStoredLocale(),
      browser: globalThis.navigator?.languages ?? [],
    }),
  );
  created.on("languageChanged", applyDocumentLanguage);
  applyDocumentLanguage(created.language);
  instance = created;
  return created;
}

/**
 * Plug-in point for the signed-in user's saved preference (`users.locale`).
 * Once authentication exists, call this with the value returned by the profile
 * endpoint (and with `null` on sign-out). It outranks the stored and browser
 * choices; the value is mirrored to localStorage so the next visit starts in
 * the same language before the profile is loaded.
 */
export async function setUserLocalePreference(locale: string | null): Promise<void> {
  userLocale = isLocale(locale) ? locale : null;
  if (!userLocale) return;
  writeStoredLocale(userLocale);
  if (instance) await instance.changeLanguage(userLocale);
}

/**
 * Registers how an explicit locale choice is saved for the signed-in user
 * (for example a `PATCH /me/locale` call). Without a persister the choice only
 * lives in localStorage.
 */
export function setLocalePersister(
  persist: ((locale: Locale) => void | Promise<void>) | null,
): void {
  persister = persist;
}

/** Applies an explicit choice made in the UI: switches language, remembers it and saves it. */
export async function setLocale(locale: Locale): Promise<void> {
  userLocale = locale;
  writeStoredLocale(locale);
  await getI18n().changeLanguage(locale);
  await persister?.(locale);
}
