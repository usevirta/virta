/**
 * Catalog checks, run with `pnpm i18n:check`.
 *
 * - Parity: every logical key of a locale exists in all other locales (web and API email catalogs).
 * - Plurals: keys ending in _zero/_one/_two/_few/_many/_other form one logical key. Each locale must
 *   provide the categories Intl.PluralRules reports for it (at least _other) and nothing else.
 * - Variables: {{vars}} used by a logical key are the same in every locale.
 * - Unused keys (web only): every key must be referenced by t("ns:key"), t("key", { ns }) or t("key")
 *   under useT("ns") in apps/web/src. A template key such as t(`locale.name.${code}`) marks the whole
 *   prefix `locale.name.` as used. Panel definitions (`titleKey: "..."`) count as usage of a key
 *   in the common namespace, where the shell translates panel titles.
 * - Dynamic families: the `errors` namespace is keyed by error code, so it is validated against the
 *   shared error code list instead of source usage. Codes outside that list must be allowlisted in
 *   EXTRA_ERROR_KEYS. Other keys that are only exercised by tests are allowlisted in ALLOW_UNUSED
 *   (patterns `ns:key`, with a trailing `*` as wildcard).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DOMAIN_ERROR_CODES } from "@virta/schema/errors";
import { SUPPORTED_LOCALES } from "@virta/schema/locales";

export type Catalog = Record<string, unknown>;
/** locale -> namespace -> catalog */
export type CatalogSet = Record<string, Record<string, Catalog>>;
export type Issue = { kind: string; message: string };
export type SourceFile = { path: string; text: string };

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;
const ERRORS_NAMESPACE = "errors";
/** The shell translates panel titles (`definePanel({ titleKey })`) in this namespace. */
const PANEL_TITLE_NAMESPACE = "common";

/** Error codes that are translated but not part of the shared API error code list. */
export const EXTRA_ERROR_KEYS = [
  "network",
  "magic_link_invalid",
  "oauth_failed",
  "oauth_denied",
  "oauth_email_unverified",
  "oauth_invalid_state",
  "oauth_domain_not_allowed",
];
/** Keys that exist for demos and tests only, so source scanning cannot see them. */
export const ALLOW_UNUSED = ["common:demo.*", "common:items.*"];
export const ERROR_CODES = [...DOMAIN_ERROR_CODES, "internal"];

type LogicalKey = { categories: Set<string>; vars: Set<string> };

function flatten(value: unknown, prefix = "", out = new Map<string, string>()) {
  if (typeof value === "string") out.set(prefix, value);
  else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      flatten(child, prefix ? `${prefix}.${key}` : key, out);
    }
  }
  return out;
}

export function extractVars(message: string): Set<string> {
  const vars = new Set<string>();
  for (const match of message.matchAll(/\{\{\s*([^,}\s]+)[^}]*\}\}/g)) vars.add(match[1] ?? "");
  return vars;
}

/** Groups plural forms under one logical key and merges the variables of all its forms. */
export function logicalKeys(catalog: Catalog): Map<string, LogicalKey> {
  const result = new Map<string, LogicalKey>();
  for (const [key, message] of flatten(catalog)) {
    const plural = PLURAL_SUFFIX.exec(key);
    const base = plural ? key.slice(0, plural.index) : key;
    const entry = result.get(base) ?? { categories: new Set<string>(), vars: new Set<string>() };
    if (plural?.[1]) entry.categories.add(plural[1]);
    for (const name of extractVars(message)) entry.vars.add(name);
    result.set(base, entry);
  }
  return result;
}

function pluralCategories(locale: string): string[] {
  return new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
}

const sorted = (values: Iterable<string>) => [...values].sort().join(", ");

/** Parity, plural categories and variable consistency across locales. */
export function checkParity(set: CatalogSet, scope: string): Issue[] {
  const issues: Issue[] = [];
  const locales = Object.keys(set);
  const namespaces = new Set(locales.flatMap((locale) => Object.keys(set[locale] ?? {})));

  for (const namespace of [...namespaces].sort()) {
    const perLocale = new Map<string, Map<string, LogicalKey>>();
    for (const locale of locales) {
      const catalog = set[locale]?.[namespace];
      if (!catalog) {
        issues.push({
          kind: "missing-namespace",
          message: `${scope}: namespace "${namespace}" is missing in "${locale}"`,
        });
        continue;
      }
      perLocale.set(locale, logicalKeys(catalog));
    }

    const allKeys = new Set([...perLocale.values()].flatMap((keys) => [...keys.keys()]));
    for (const key of [...allKeys].sort()) {
      const label = `${scope}: ${namespace}:${key}`;
      let reference: { locale: string; vars: Set<string> } | undefined;
      for (const [locale, keys] of perLocale) {
        const entry = keys.get(key);
        if (!entry) {
          issues.push({ kind: "missing-key", message: `${label} is missing in "${locale}"` });
          continue;
        }
        if (entry.categories.size > 0) {
          const expected = new Set(pluralCategories(locale));
          const missing = [...expected].filter((c) => !entry.categories.has(c));
          const extra = [...entry.categories].filter((c) => !expected.has(c));
          if (missing.length > 0) {
            issues.push({
              kind: "plural-missing",
              message: `${label} in "${locale}" lacks plural forms: ${sorted(missing)}`,
            });
          }
          if (extra.length > 0) {
            issues.push({
              kind: "plural-extra",
              message: `${label} in "${locale}" has unsupported plural forms: ${sorted(extra)}`,
            });
          }
        }
        if (!reference) reference = { locale, vars: entry.vars };
        else if (sorted(reference.vars) !== sorted(entry.vars)) {
          issues.push({
            kind: "vars-mismatch",
            message: `${label} variables differ: "${reference.locale}" {{${sorted(reference.vars)}}} vs "${locale}" {{${sorted(entry.vars)}}}`,
          });
        }
      }
    }
  }
  return issues;
}

type Usage = { exact: Set<string>; prefixes: Set<string> };

/** Finds t("key"), t("ns:key"), t("key", { ns: "x" }) and t(`prefix.${x}`) calls, per file. */
export function findUsage(sources: SourceFile[], namespaces: string[]): Usage {
  const usage: Usage = { exact: new Set(), prefixes: new Set() };
  const known = new Set(namespaces);
  for (const { text } of sources) {
    const declared = [...text.matchAll(/\buseT\(\s*(?:["'`]([\w-]+)["'`])?\s*\)/g)].map(
      (m) => m[1] ?? "common",
    );
    const fileNamespaces = declared.length > 0 ? declared : ["common"];
    const calls = text.matchAll(/\bt\(\s*(["'`])((?:(?!\1)[^\\])*)\1\s*(?:,\s*\{([^}]*)\})?/g);
    for (const call of calls) {
      const raw = call[2] ?? "";
      const optionNs = /\bns:\s*["'`]([\w-]+)["'`]/.exec(call[3] ?? "")?.[1];
      let key = raw;
      let targets = optionNs ? [optionNs] : fileNamespaces;
      const colon = raw.indexOf(":");
      if (colon > 0 && known.has(raw.slice(0, colon))) {
        targets = [raw.slice(0, colon)];
        key = raw.slice(colon + 1);
      }
      const dynamic = key.indexOf("${");
      for (const namespace of targets) {
        if (dynamic >= 0) usage.prefixes.add(`${namespace}:${key.slice(0, dynamic)}`);
        else usage.exact.add(`${namespace}:${key}`);
      }
    }
    for (const match of text.matchAll(/\btitleKey:\s*(["'`])([\w.-]+)\1/g)) {
      usage.exact.add(`${PANEL_TITLE_NAMESPACE}:${match[2] ?? ""}`);
    }
  }
  return usage;
}

function matchesPattern(id: string, pattern: string): boolean {
  return pattern.endsWith("*") ? id.startsWith(pattern.slice(0, -1)) : id === pattern;
}

export type UnusedOptions = {
  catalogs: Record<string, Catalog>;
  sources: SourceFile[];
  errorCodes?: readonly string[];
  extraErrorKeys?: readonly string[];
  allowUnused?: readonly string[];
};

/** Unused keys in the source language catalogs, plus the errors namespace against the code list. */
export function checkUnused(options: UnusedOptions): Issue[] {
  const { catalogs, sources, errorCodes = [], extraErrorKeys = [], allowUnused = [] } = options;
  const issues: Issue[] = [];
  const usage = findUsage(sources, Object.keys(catalogs));

  for (const [namespace, catalog] of Object.entries(catalogs)) {
    const keys = [...logicalKeys(catalog).keys()];
    if (namespace === ERRORS_NAMESPACE) {
      for (const code of errorCodes) {
        if (!keys.includes(code)) {
          issues.push({
            kind: "missing-error-code",
            message: `${namespace}:${code} is a shared error code without a translation`,
          });
        }
      }
      for (const key of keys) {
        if (!errorCodes.includes(key) && !extraErrorKeys.includes(key)) {
          issues.push({
            kind: "unknown-error-code",
            message: `${namespace}:${key} is not a shared error code (allowlist it in EXTRA_ERROR_KEYS)`,
          });
        }
      }
      continue;
    }
    for (const key of keys) {
      const id = `${namespace}:${key}`;
      const used =
        usage.exact.has(id) ||
        [...usage.prefixes].some((prefix) => id.startsWith(prefix)) ||
        allowUnused.some((pattern) => matchesPattern(id, pattern));
      if (!used) issues.push({ kind: "unused-key", message: `${id} is not used in source` });
    }
  }
  return issues;
}

function readJson(path: string): Catalog {
  return JSON.parse(readFileSync(path, "utf8")) as Catalog;
}

function loadCatalogSet(dir: string, locales: readonly string[]): CatalogSet {
  const set: CatalogSet = {};
  for (const locale of locales) {
    set[locale] = {};
    const localeDir = join(dir, locale);
    for (const file of readdirSync(localeDir)) {
      if (file.endsWith(".json")) {
        const catalogs = set[locale];
        if (catalogs) catalogs[file.slice(0, -".json".length)] = readJson(join(localeDir, file));
      }
    }
  }
  return set;
}

function listSources(dir: string, out: SourceFile[] = []): SourceFile[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) listSources(path, out);
    else if (/\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) {
      out.push({ path, text: readFileSync(path, "utf8") });
    }
  }
  return out;
}

export function run(root: string): Issue[] {
  const webCatalogs = resolve(root, "apps/web/src/i18n/locales");
  const web = loadCatalogSet(webCatalogs, SUPPORTED_LOCALES);
  const email = loadCatalogSet(resolve(root, "apps/api/src/i18n/catalogs"), SUPPORTED_LOCALES);
  const comments: CatalogSet = {};
  for (const locale of SUPPORTED_LOCALES) {
    comments[locale] = {
      email: readJson(resolve(root, "packages/schema/src/mail", locale + ".json")),
    };
  }
  return [
    ...checkParity(comments, "comment mail"),
    ...checkParity(web, "web"),
    ...checkParity(email, "api"),
    ...checkUnused({
      catalogs: web["en"] ?? {},
      sources: listSources(resolve(root, "apps/web/src")),
      errorCodes: ERROR_CODES,
      extraErrorKeys: EXTRA_ERROR_KEYS,
      allowUnused: ALLOW_UNUSED,
    }),
  ];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const issues = run(resolve(fileURLToPath(import.meta.url), "../.."));
  for (const issue of issues) process.stderr.write(`[${issue.kind}] ${issue.message}\n`);
  if (issues.length > 0) {
    process.stderr.write(`i18n:check found ${issues.length} problem(s)\n`);
    process.exit(1);
  }
  process.stdout.write("i18n:check passed\n");
}
