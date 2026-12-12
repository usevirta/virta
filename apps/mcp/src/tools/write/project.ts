import { FontFace, ProjectSettings } from "@virta/schema";
import { ConflictError, NotFoundError } from "@virta/schema/errors";
import {
  addBreakpoint,
  BREAKPOINT_NAME_MAX,
  readBreakpointSettings,
  removeBreakpoint,
  setDefaultBreakpoint,
  setDefaultFont,
  setWriteTailwind,
  updateBreakpoint,
} from "@virta/schema/ops";
import { z } from "zod";
import { jsonResult, ProjectIdInput } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";
import { changeProject, invalid, writeHints } from "./common";
import type { Db } from "@virta/schema/db";

export function registerProjectWrites(registry: ToolRegistry, { db }: { db: Db }) {
  registry.register(
    defineTool({
      name: "project.setSettings",
      title: "Set project settings",
      description:
        "Set Tailwind writing or the default font family. A null defaultFont clears the family.",
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject({
        projectId: ProjectIdInput,
        writeTailwind: z.boolean().optional(),
        defaultFont: FontFace.shape.family.nullable().optional(),
      }),
      handler: async ({ projectId, writeTailwind, defaultFont }, { session }) =>
        jsonResult(
          await changeProject(db, await session(projectId), (root) => {
            if (!ProjectSettings.safeParse(root.meta.get("settings")).success)
              throw new ConflictError("Project settings unavailable");
            if (writeTailwind !== undefined) setWriteTailwind(root, writeTailwind);
            if (defaultFont !== undefined) setDefaultFont(root, defaultFont, "agent");
            return ProjectSettings.parse(root.meta.get("settings"));
          }),
        ),
    }),
  );
  registry.register(
    defineTool({
      name: "breakpoint.update",
      title: "Edit project breakpoints",
      description:
        "Add with name and width, update by id, setDefault by id, or remove by id. Updating width resizes bound frames. Removing a breakpoint unbinds them.",
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject({
        projectId: ProjectIdInput,
        op: z.enum(["add", "update", "setDefault", "remove"]),
        id: z.string().min(1).optional(),
        name: z.string().trim().min(1).max(BREAKPOINT_NAME_MAX).optional(),
        width: z.int().optional(),
      }),
      handler: async ({ projectId, op, id, name, width }, { session }) =>
        jsonResult(
          await changeProject(db, await session(projectId), (root) => {
            let result;
            if (op === "add") {
              if (!name || width === undefined) throw invalid("Supply name and width");
              result = addBreakpoint(root, { name, width });
            } else {
              if (!id) throw invalid("Supply a breakpoint id");
              if (op === "update" && !name && width === undefined)
                throw invalid("Supply name or width");
              result =
                op === "update"
                  ? updateBreakpoint(root, id, { name, width })
                  : op === "setDefault"
                    ? setDefaultBreakpoint(root, id)
                    : removeBreakpoint(root, id);
            }
            if (!result.ok) {
              if (result.error === "not_found") throw new NotFoundError("Breakpoint not found");
              if (result.error === "last" || result.error === "is_default")
                throw new ConflictError(result.error);
              throw invalid(result.error);
            }
            return readBreakpointSettings(root);
          }),
        ),
    }),
  );
}
