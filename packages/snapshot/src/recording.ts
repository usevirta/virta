import { Modifier, Vid } from "@virta/schema";
import { z } from "zod";
import {
  MAX_RECORDED_ACTIONS,
  MAX_RECORDED_FALLBACK_LENGTH,
  MAX_RECORDED_KEY_LENGTH,
  MAX_RECORDED_SELECTOR_LENGTH,
  MAX_RECORDED_TEXT_LENGTH,
  MAX_RECORDED_VALUES,
  MAX_RECORDING_BYTES,
  utf8Length,
} from "./recording-limits";
const RecordedFallback = z.strictObject({
  css: z.string().min(1).max(MAX_RECORDED_SELECTOR_LENGTH).optional(),
  text: z.string().min(1).max(MAX_RECORDED_FALLBACK_LENGTH).optional(),
  role: z.string().min(1).max(MAX_RECORDED_FALLBACK_LENGTH).optional(),
  name: z.string().min(1).max(MAX_RECORDED_FALLBACK_LENGTH).optional(),
});

/** A target as the recorder makes it: a vid with fallbacks, or fallbacks alone. */
const RecordedTarget = z.union([
  z.strictObject({ vid: Vid, fallback: RecordedFallback.optional() }),
  z.strictObject({
    fallback: RecordedFallback.refine(
      (fallback) =>
        fallback.css !== undefined || fallback.text !== undefined || fallback.role !== undefined,
    ),
  }),
]);

const RecordedModifiers = z.array(Modifier).max(4).optional();
const RecordedText = z.string().max(MAX_RECORDED_TEXT_LENGTH);
const Offset = z.number().int().min(-1e7).max(1e7);

/**
 * An action as the recorder makes it (05 · Recorder): only the kinds it records (never `eval`
 * nor an unknown type), with every text, value, list and fallback within the recorder's limits.
 * Frame messages are untrusted: the host keeps a recorded action only if it passes this schema,
 * and a recording only up to `MAX_RECORDING_BYTES`.
 */
export const RecordedAction = z.discriminatedUnion("t", [
  z.strictObject({
    t: z.literal("click"),
    target: RecordedTarget,
    button: z.literal("right").optional(),
    modifiers: RecordedModifiers,
    count: z.literal(2).optional(),
  }),
  z.strictObject({ t: z.literal("focus"), target: RecordedTarget }),
  z.strictObject({ t: z.literal("blur"), target: RecordedTarget }),
  z.strictObject({
    t: z.literal("type"),
    target: RecordedTarget,
    text: RecordedText,
    replace: z.literal(true),
  }),
  z.strictObject({
    t: z.literal("press"),
    key: z.string().min(1).max(MAX_RECORDED_KEY_LENGTH),
    modifiers: RecordedModifiers,
    target: RecordedTarget.optional(),
  }),
  z.strictObject({ t: z.literal("check"), target: RecordedTarget, checked: z.boolean() }),
  z.strictObject({
    t: z.literal("select"),
    target: RecordedTarget,
    values: z.array(RecordedText).max(MAX_RECORDED_VALUES),
  }),
  z.strictObject({ t: z.literal("setValue"), target: RecordedTarget, value: RecordedText }),
  z.strictObject({
    t: z.literal("scroll"),
    target: RecordedTarget.optional(),
    x: Offset,
    y: Offset,
  }),
  z.strictObject({ t: z.literal("submit"), target: RecordedTarget }),
]);
export type RecordedAction = z.infer<typeof RecordedAction>;

// The timeline can also insert a wait or force hover on an element.
export const recordedTake = z
  .array(
    z.discriminatedUnion("t", [
      ...RecordedAction.options,
      z.strictObject({ t: z.literal("wait"), ms: z.number().nonnegative() }),
      z.strictObject({
        t: z.literal("forceState"),
        target: z.strictObject({ vid: Vid }),
        states: z.tuple([z.literal("hover")]),
      }),
    ]),
  )
  .min(1)
  .max(MAX_RECORDED_ACTIONS)
  .refine(
    (actions) => actions.reduce((sum, a) => sum + recordingSize(a), 0) <= MAX_RECORDING_BYTES,
    "Recording exceeds the byte limit",
  );

export function recordingSize(action: unknown) {
  return utf8Length(JSON.stringify(action));
}
