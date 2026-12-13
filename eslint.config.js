import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import { importX } from "eslint-plugin-import-x";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import i18next from "eslint-plugin-i18next";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/dist/**", "**/build/**", "**/coverage/**", "**/.turbo/**", "**/node_modules/**"],
  },
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        projectService: {
          // apps/web/vite.config.ts is part of the root project (scripts/editor-csp.test.ts).
          allowDefaultProject: [
            "apps/*/vitest.config.ts",
            "apps/*/vitest.browser.config.ts",
            "packages/*/vite.config.ts",
            "packages/runtime/vite.engine.config.ts",
            "packages/*/vitest.config.ts",
            "packages/*/vitest.browser.config.ts",
            "packages/schema/drizzle.config.ts",
          ],
          maximumDefaultProjectFileMatchCount_THIS_WILL_SLOW_DOWN_LINTING: 16,
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { "import-x": importX },
    rules: {
      "no-console": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": "error",
      "import-x/order": [
        "error",
        {
          groups: ["builtin", "external", "internal", "parent", "sibling", "index", "type"],
          alphabetize: { order: "asc", caseInsensitive: true },
        },
      ],
      "import-x/no-duplicates": "error",
    },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}", "apps/site/**/*.{ts,tsx}"],
    languageOptions: { globals: globals.browser },
    plugins: { react, "react-hooks": reactHooks },
    settings: { react: { version: "19" } },
    rules: {
      ...react.configs.recommended.rules,
      ...react.configs["jsx-runtime"].rules,
      ...reactHooks.configs.recommended.rules,
    },
  },
  {
    ...i18next.configs["flat/recommended"],
    files: ["apps/web/**/*.tsx"],
    ignores: ["**/*.test.tsx", "**/*.spec.tsx"],
    rules: {
      "i18next/no-literal-string": [
        "error",
        {
          mode: "jsx-only",
          "jsx-attributes": {
            exclude: ["className", "style", "type", "key", "id", "htmlFor", "role", "data-.*"],
          },
        },
      ],
    },
  },
  {
    // Development-only gallery: sample content, never shipped and never translated.
    files: ["apps/web/src/dev/**/*.tsx"],
    rules: { "i18next/no-literal-string": "off" },
  },
  {
    // Packages are shared by every app and must never depend on one.
    files: ["packages/*/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@virta/web",
                "@virta/web/*",
                "@virta/api",
                "@virta/api/*",
                "@virta/collab",
                "@virta/collab/*",
                "@virta/mcp",
                "@virta/mcp/*",
                "@virta/render-origin",
                "@virta/render-origin/*",
                "@virta/worker",
                "@virta/worker/*",
                "**/apps/*",
                "**/apps/**",
              ],
              message: "Packages may not import from apps.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["**/*.js", "**/*.mjs", "**/*.cjs"],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: { globals: globals.node },
  },
  {
    files: ["scripts/**", "**/*.config.{js,ts}"],
    rules: { "no-console": "off" },
  },
  prettier,
);
