# shadcn/ui starter

From the repository root, run `pnpm --dir apps/api seed:shadcn WORKSPACE_UUID USER_UUID [prefix] [--skip-existing]`
with a workspace editor or admin and a migrated database. The default tag prefix is
`ui`. A prefix already in use is rejected so reseeding cannot overwrite edits.
Pass `--skip-existing` to return the existing library without changing its draft.
The prefix check runs under the workspace creation lock.

The command creates an editable workspace draft with a Tailwind v4 import.
Publish the library and use Copy library in the destination project for local,
editable masters. Enable Tailwind in that project's Imports panel. The project's
Tailwind configuration remains its own.

The recipes use native light DOM controls and the stock zinc palette. Replace
slot content with instance children, or set the label and placeholder attributes
on the input and textarea. For example, `<ui-button>Save</ui-button>`.

Use `field-id` to set an explicit label target on input and textarea.
Use `variant="alert"` for assertive notifications, `variant="separator"`
for semantic dividers, and `heading-level="2"` for a second-level card title.
Set `aria-label` on icon-only buttons.

To regenerate the ten Chromium baselines run
`pnpm --dir apps/web test:browser src/features/tailwind/shadcn.browser.test.tsx --update`
and review the PNGs in
`apps/web/src/features/tailwind/__screenshots__/shadcn.browser.test.tsx/`.
