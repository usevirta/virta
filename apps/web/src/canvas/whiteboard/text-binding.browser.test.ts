import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { bindTextarea } from "./text-binding";

/** A field bound to the text of one doc, and a second doc standing for a collaborator. */
function setup(initial: string) {
  const doc = new Y.Doc();
  const text = doc.getText("t");
  text.insert(0, initial);
  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  const field = document.createElement("textarea");
  document.body.append(field);
  field.focus();
  const unbind = bindTextarea(field, text);
  /** Sends the collaborator's change to the bound doc. */
  const remote = (change: (other: Y.Text) => void) => {
    const before = Y.encodeStateVector(peer);
    change(peer.getText("t"));
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, before));
  };
  return { text, field, remote, unbind };
}

/** What an input method does to the field: the composed text replaces the selection. */
function compose(field: HTMLTextAreaElement, steps: string[], at: number) {
  field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
  let last = "";
  for (const step of steps) {
    field.setRangeText(step, at, at + last.length, "end");
    last = step;
    field.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: step }));
    field.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        isComposing: true,
        inputType: "insertCompositionText",
        data: step,
      }),
    );
  }
}

const end = (field: HTMLTextAreaElement, data: string) => {
  field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data }));
};

afterEach(() => {
  document.body.replaceChildren();
});

describe("bindTextarea with an input method", () => {
  it("writes the composed text once, when the composition ends", () => {
    const { text, field } = setup("note ");
    compose(field, ["k", "か", "かん", "漢"], 5);
    expect(text.toJSON()).toBe("note ");
    end(field, "漢");
    expect(text.toJSON()).toBe("note 漢");
    expect(field.value).toBe("note 漢");
  });

  it("holds remote changes during a composition and merges them when it ends", () => {
    const { text, field, remote } = setup("note");
    compose(field, ["に", "日"], 4);
    remote((other) => {
      other.insert(0, "A ");
    });
    // The field is left to the input method meanwhile.
    expect(field.value).toBe("note日");
    expect(text.toJSON()).toBe("A note");
    end(field, "日");
    expect(text.toJSON()).toBe("A note日");
    expect(field.value).toBe("A note日");
    expect([field.selectionStart, field.selectionEnd]).toEqual([7, 7]);
  });

  it("keeps remote changes after the caret and applies them once composing stops", () => {
    const { text, field, remote } = setup("ab");
    field.setSelectionRange(1, 1);
    compose(field, ["é"], 1);
    remote((other) => {
      other.insert(2, "!");
    });
    end(field, "é");
    expect(text.toJSON()).toBe("aéb!");
    expect(field.value).toBe("aéb!");
    expect(field.selectionStart).toBe(2);
  });

  it("applies remote changes right away when nothing is composed", () => {
    const { field, remote } = setup("note");
    field.setSelectionRange(4, 4);
    remote((other) => {
      other.insert(0, "A ");
    });
    expect(field.value).toBe("A note");
    expect(field.selectionStart).toBe(6);
  });
});
