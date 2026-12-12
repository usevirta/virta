export type Kind = "checked" | "open" | "hover" | "focus" | "value";
export function quickStates(
  tag: string,
  inputType: string,
  toggle: boolean,
  open: boolean,
): Kind[] {
  const kinds: Kind[] = ["hover", "focus"];
  if (tag === "input" && ["checkbox", "radio"].includes(inputType)) kinds.unshift("checked");
  else if (tag === "details" || tag === "summary" || toggle) {
    if (!open) kinds.unshift("open");
  } else if (
    tag === "textarea" ||
    (tag === "input" &&
      !["password", "file", "button", "submit", "reset", "image", "hidden"].includes(inputType))
  )
    kinds.unshift("value");
  return kinds;
}
