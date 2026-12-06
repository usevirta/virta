/**
 * Submits the target's form with `requestSubmit`, so validation and `submit` listeners run as
 * for a user. The target is the form, a submit button (used as submitter) or any element in it.
 * The method is taken from the prototype: a control named "requestSubmit" shadows it on the form.
 */
export function submit(element: Element): void {
  const form =
    element instanceof HTMLFormElement
      ? element
      : "form" in element && element.form instanceof HTMLFormElement
        ? element.form
        : element.closest("form");
  if (!form) throw new Error(`submit found no form for <${element.localName}>`);
  const submitter =
    (element instanceof HTMLButtonElement && element.type === "submit") ||
    (element instanceof HTMLInputElement && (element.type === "submit" || element.type === "image"))
      ? element
      : null;
  HTMLFormElement.prototype.requestSubmit.call(form, submitter?.form === form ? submitter : null);
}
