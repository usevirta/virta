import { describeTarget, resolveTarget } from "../resolve";
import { isSecret } from "../secret-field";
import { check } from "./check";
import { click } from "./click";
import { drag } from "./drag";
import { evaluate } from "./eval";
import { blur, focus } from "./focus";
import { forceState } from "./force-state";
import { hover } from "./hover";
import { navigate } from "./navigate";
import { press } from "./press";
import { scroll } from "./scroll";
import { select } from "./select";
import { setAttr } from "./set-attr";
import { setClass } from "./set-class";
import { setStorage } from "./set-storage";
import { setValue } from "./set-value";
import { submit } from "./submit";
import { type } from "./type";
import { upload } from "./upload";
import { wait } from "./wait";
import type { StorageAreas } from "./set-storage";
import type { UploadOptions } from "./upload";
import type { WaitOptions } from "./wait";
import type { Action, KnownAction, Target } from "@virta/schema";

/** What the host provides to the actions that reach outside the DOM. */
export interface ActionContext extends WaitOptions, UploadOptions {
  rejectSecretFields?: boolean;
  storage?: StorageAreas;
}

/**
 * Something to show next to the snapshot without failing it: an action this version does not
 * know (`unknown`) or cannot run (`unsupported`), both skipped, or `eval` code that ran.
 */
export interface ActionWarning {
  kind: "unknown" | "unsupported" | "eval";
  t: string;
  reason?: string;
}

export interface ActionReport {
  /** Vids proposed by targets found through a fallback, in the order they were resolved. */
  repairs: string[];
  warnings: ActionWarning[];
}

/** Thrown when no element matches a target: the replay stops at that action. */
export class TargetNotFoundError extends Error {
  override name = "TargetNotFoundError";
  constructor(readonly target: Target) {
    super(`target not found: ${describeTarget(target)}`);
  }
}

/**
 * Runs one action of a snapshot: resolves its targets (collecting repair proposals) and
 * dispatches it. Unknown `t` values and actions that cannot run here are skipped and reported
 * as warnings; anything else that goes wrong throws, which stops the replay.
 */
export async function runAction(
  doc: Document,
  action: Action,
  context: ActionContext = {},
): Promise<ActionReport> {
  const report: ActionReport = { repairs: [], warnings: [] };
  const find = (target: Target): Element => {
    const resolution = resolveTarget(doc, target);
    if (!resolution) throw new TargetNotFoundError(target);
    if (resolution.proposedVid) report.repairs.push(resolution.proposedVid);
    return resolution.element;
  };

  // Unknown actions also carry a string `t`: the default branch catches them.
  const known = action as KnownAction;
  switch (known.t) {
    case "click":
      click(find(known.target), known);
      break;
    case "hover":
      hover(find(known.target));
      break;
    case "focus":
      focus(find(known.target));
      break;
    case "blur":
      blur(find(known.target));
      break;
    case "type": {
      const field = find(known.target);
      if (context.rejectSecretFields && isSecret(field))
        throw new Error("Cannot record a secret field");
      type(field, known);
      break;
    }
    case "press":
      press(doc, known, known.target && find(known.target));
      break;
    case "check":
      check(find(known.target), known);
      break;
    case "select":
      select(find(known.target), known);
      break;
    case "setValue":
      setValue(find(known.target), known);
      break;
    case "upload":
      await upload(find(known.target), known, context);
      break;
    case "scroll":
      scroll(doc, known, known.target && find(known.target));
      break;
    case "drag":
      drag(find(known.from), "dx" in known.to ? known.to : find(known.to));
      break;
    case "submit":
      submit(find(known.target));
      break;
    case "navigate":
      navigate(doc, known);
      break;
    case "wait": {
      const resolution = await wait(doc, known, context);
      if (resolution?.proposedVid) report.repairs.push(resolution.proposedVid);
      break;
    }
    case "setAttr":
      setAttr(find(known.target), known);
      break;
    case "setClass":
      setClass(find(known.target), known);
      break;
    case "setStorage":
      setStorage(doc, known, context.storage);
      break;
    case "eval":
      report.warnings.push(
        evaluate(doc, known) === "ran"
          ? { kind: "eval", t: "eval" }
          : { kind: "unsupported", t: "eval", reason: "the page policy blocks inline scripts" },
      );
      break;
    case "forceState":
      forceState(find(known.target), known);
      break;
    default:
      report.warnings.push({ kind: "unknown", t: action.t });
  }
  return report;
}
