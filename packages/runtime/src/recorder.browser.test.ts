/**
 * The recorder (M6-08) with real user input (trusted events from the browser driver): directly in
 * the test document, and end to end in a sandboxed frame running the built runtime and engine.
 */
import { runSnapshot } from "@virta/snapshot";
import { afterEach, describe, expect, inject, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { hostMessage, postToFrame, readFrameMessage, SNAPSHOT_ATTRIBUTE } from "./protocol";
import { createRecorder } from "./recorder";
import type { FrameMessage } from "./protocol";
import type { RecordingLimits } from "./recorder";
import type { Action, Target } from "@virta/schema";

const runtime = inject("runtimeBundle").replace(/<\/(script)/gi, "<\\/$1");
const engine = inject("snapshotEngineBundle").replace(/<\/(script)/gi, "<\\/$1");
const FRAME_ID = "frame-rec";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function mount(html: string): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  cleanups.push(() => container.remove());
  return container;
}

/** Records in the test document; returns the actions as the host would hold them. */
function record(limits?: RecordingLimits) {
  const actions: Action[] = [];
  let truncations = 0;
  const recorder = createRecorder(
    window,
    (index, action) => {
      actions[index] = action;
    },
    () => {
      truncations++;
    },
    limits,
  );
  let stopped = false;
  const stop = () => {
    stopped = true;
    return recorder.stop();
  };
  cleanups.push(() => {
    if (!stopped) recorder.stop();
  });
  return { actions, stop, truncations: () => truncations };
}

const FORM =
  '<form id="f" onsubmit="event.preventDefault()">' +
  '<input id="name" data-vid="name0001">' +
  '<label><input id="news" type="checkbox" data-vid="news0001"> News</label>' +
  '<select id="size" size="2" data-vid="size0001"><option value="s">S</option><option value="m">M</option></select>' +
  '<input id="volume" type="range" min="0" max="10" value="2" data-vid="vol00001">' +
  '<button type="button" id="save" data-vid="save0001"><span data-vid="savelbl1">Save</span></button>' +
  '<textarea id="notes" data-vid="notes001"></textarea>' +
  '<ul id="list"></ul>' +
  '<div id="empty" style="height: 40px"></div>' +
  "</form>";

/** What the form shows: the state a replay must reproduce. */
function formState(root: ParentNode) {
  const field = (id: string) => root.querySelector<HTMLInputElement>(`#${id}`);
  return {
    name: field("name")?.value,
    news: field("news")?.checked,
    size: root.querySelector<HTMLSelectElement>("#size")?.value,
    volume: field("volume")?.value,
    notes: root.querySelector<HTMLTextAreaElement>("#notes")?.value,
    items: [...root.querySelectorAll("#list li")].map((item) => item.textContent),
    classes: root.querySelector("#name")?.className,
  };
}

/**
 * Records `interact` on a form wired by `script`, then replays the actions on a fresh copy and
 * expects the same state, page handlers' effects included.
 */
async function roundTrip(
  script: (root: HTMLElement) => void,
  interact: (root: HTMLElement) => Promise<void>,
) {
  const recorded = mount(FORM);
  script(recorded);
  const { actions, stop } = record();
  await interact(recorded);
  stop();
  const expected = formState(recorded);
  cleanups.splice(0).forEach((cleanup) => cleanup());
  const replayed = mount(FORM);
  script(replayed);
  const result = await runSnapshot(document, { actions: structuredClone(actions) });
  expect(result.failure).toBeUndefined();
  expect(formState(replayed)).toEqual(expected);
  return { actions, state: expected };
}

const vid = (value: string) => expect.objectContaining({ vid: value }) as Target;

describe("recorder", () => {
  it("merges typing into one type action and records a checkbox as check", async () => {
    mount(FORM);
    const { actions } = record();
    await userEvent.click(document.getElementById("name")!);
    await userEvent.keyboard("hello");
    await userEvent.click(document.getElementById("news")!);
    expect(actions).toEqual([
      { t: "type", target: vid("name0001"), text: "hello", replace: true },
      { t: "check", target: vid("news0001"), checked: true },
    ]);
  });

  it("records each committed select change and range step as its own action", async () => {
    mount(FORM);
    const { actions } = record();
    await userEvent.click(document.querySelector("label")!);
    await userEvent.click(document.querySelector("#size option[value=m]")!);
    await userEvent.click(document.querySelector("#size option[value=s]")!);
    await userEvent.click(document.getElementById("volume")!, { position: { x: 1, y: 5 } });
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(actions.map((action) => action.t)).toEqual([
      "check",
      "select",
      "select",
      "setValue",
      "setValue",
      "setValue",
    ]);
    expect(actions.slice(1, 3)).toMatchObject([{ values: ["m"] }, { values: ["s"] }]);
    expect(actions.slice(3)).toMatchObject([{ value: "0" }, { value: "1" }, { value: "2" }]);
  });

  it("records the element clicked, double clicks on it and keys that do not type", async () => {
    mount(FORM);
    const { actions } = record();
    await userEvent.click(document.querySelector("#save span")!);
    // On the button's own edge, not on its label.
    await userEvent.dblClick(document.getElementById("save")!, { position: { x: 1, y: 1 } });
    await userEvent.click(document.getElementById("name")!);
    await userEvent.keyboard("{Escape}");
    expect(actions).toEqual([
      { t: "click", target: vid("savelbl1") },
      { t: "click", target: vid("save0001"), count: 2 },
      { t: "press", key: "Escape", target: vid("name0001") },
    ]);
  });

  it("does not merge a double click into a click on another element or button", async () => {
    mount(FORM);
    const { actions } = record();
    await userEvent.click(document.querySelector("#save span")!);
    await userEvent.dblClick(document.getElementById("empty")!);
    await userEvent.click(document.getElementById("empty")!, { button: "right" });
    expect(
      actions.map((action) => [action.t, "count" in action ? action.count : undefined]),
    ).toEqual([
      ["click", undefined],
      ["click", 2],
      ["click", undefined],
    ]);
    expect(actions[2]).toMatchObject({ button: "right" });
  });

  it("targets elements the page created through their fallbacks alone", async () => {
    mount(FORM);
    const list = document.getElementById("list")!;
    list.innerHTML =
      "<li><button type='button'>First</button></li><li><button type='button'>Second</button></li>";
    const { actions } = record();
    await userEvent.click(list.querySelectorAll("button")[1]!);
    expect(actions[0]).toEqual({
      t: "click",
      target: {
        fallback: {
          role: "button",
          name: "Second",
          text: "Second",
          css: expect.any(String) as string,
        },
      },
    });
  });

  it("ignores events the page dispatches itself", async () => {
    mount(FORM);
    const { actions } = record();
    document.getElementById("save")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const name = document.getElementById("name") as HTMLInputElement;
    name.value = "scripted";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("size")!.dispatchEvent(new Event("change", { bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(actions).toEqual([]);
  });

  it("stops at the limits and says so once", async () => {
    mount(FORM);
    const few = record({ actions: 2, bytes: 1_000_000 });
    await userEvent.click(document.querySelector("#save span")!);
    await userEvent.click(document.getElementById("news")!);
    await userEvent.click(document.getElementById("news")!);
    await userEvent.click(document.querySelector("#save span")!);
    expect(few.actions).toHaveLength(2);
    expect(few.truncations()).toBe(1);
    expect(few.stop()).toEqual({ count: 2, truncated: true });

    const small = record();
    await userEvent.fill(document.getElementById("name")!, "x".repeat(10_001));
    await userEvent.click(document.getElementById("news")!);
    expect(small.actions).toEqual([]);
    expect(small.stop()).toEqual({ count: 0, truncated: true });
  });

  it("never records a secret value, only reaching the field", async () => {
    const root = mount(
      '<input id="pw" type="password" value="hunter2" data-vid="pass0001">' +
        '<input id="otp" autocomplete="one-time-code" value="424242" data-vid="otp00001">' +
        '<input id="after" data-vid="after001">',
    );
    const sent: unknown[] = [];
    const recorder = createRecorder(window, (index, action) => {
      sent.push({ index, action });
    });
    cleanups.push(() => recorder.stop());
    await userEvent.click(root.querySelector("#pw")!);
    await userEvent.keyboard("{End}x{Backspace}{Backspace}9");
    await userEvent.keyboard("{Tab}");
    await userEvent.keyboard("{End}7");
    await userEvent.click(root.querySelector("#after")!);
    recorder.stop();
    const json = JSON.stringify(sent);
    for (const secret of ["hunter", "hunte9", "x", "424242", "4242427", "9", "7"]) {
      expect(json).not.toContain(`"${secret}`);
    }
    expect(json).not.toMatch(/hunter|4242/);
    // Tab out of the password (it focuses the field on replay), the code field, the next one.
    expect(sent.map((entry) => (entry as { action: Action }).action)).toEqual([
      { t: "press", key: "Tab", target: vid("pass0001") },
      { t: "focus", target: vid("otp00001") },
      { t: "focus", target: vid("after001") },
    ]);
  });

  it("keeps a Tab's focus a click with a cancelled mousedown cannot give", async () => {
    const wire = (root: HTMLElement) => {
      const bold = root.querySelector<HTMLButtonElement>("#save")!;
      bold.addEventListener("mousedown", (event) => {
        event.preventDefault();
      });
      bold.addEventListener("focus", () => root.querySelector("#name")?.classList.add("left"));
    };
    const recorded = mount(FORM);
    wire(recorded);
    const { actions, stop } = record();
    await userEvent.click(recorded.querySelector("#volume")!, { position: { x: 1, y: 5 } });
    (recorded.querySelector("#volume") as HTMLElement).blur();
    (recorded.querySelector("#news") as HTMLElement).focus();
    await userEvent.keyboard("{Tab}{Tab}{Tab}");
    expect(document.activeElement).toBe(recorded.querySelector("#save"));
    await userEvent.click(recorded.querySelector("#save")!, { position: { x: 1, y: 1 } });
    stop();
    expect(actions.slice(-2)).toEqual([
      { t: "focus", target: vid("save0001") },
      { t: "click", target: vid("save0001") },
    ]);
    cleanups.splice(0).forEach((cleanup) => cleanup());
    const replayed = mount(FORM);
    wire(replayed);
    await runSnapshot(document, { actions: structuredClone(actions) });
    expect(document.activeElement).toBe(replayed.querySelector("#save"));
    expect(replayed.querySelector("#name")?.className).toBe("left");
  });

  it("records an Enter a chat box cancels in beforeinput as a press", async () => {
    const { actions, state } = await roundTrip(
      (root) => {
        const notes = root.querySelector<HTMLTextAreaElement>("#notes")!;
        notes.addEventListener("beforeinput", (event) => {
          if (event.inputType !== "insertLineBreak" && event.inputType !== "insertParagraph")
            return;
          event.preventDefault();
          root.querySelector("#list")?.insertAdjacentHTML("beforeend", `<li>${notes.value}</li>`);
          notes.value = "";
        });
      },
      async (root) => {
        await userEvent.click(root.querySelector("#notes")!);
        await userEvent.keyboard("hello{Enter}again{Enter}");
      },
    );
    expect(actions).toEqual([
      { t: "type", target: vid("notes001"), text: "hello", replace: true },
      { t: "press", key: "Enter", target: vid("notes001") },
      { t: "type", target: vid("notes001"), text: "again", replace: true },
      { t: "press", key: "Enter", target: vid("notes001") },
    ]);
    expect(state).toMatchObject({ notes: "", items: ["hello", "again"] });
  });

  it("counts the byte limit in UTF-8", async () => {
    mount(FORM);
    // 300 CJK characters: 300 UTF-16 units, but 900 bytes of UTF-8.
    const { actions, stop } = record({ actions: 100, bytes: 800 });
    await userEvent.fill(document.getElementById("name")!, "字".repeat(300));
    expect(actions).toEqual([]);
    expect(stop()).toEqual({ count: 0, truncated: true });
  });

  it("replays what it recorded to the same state", async () => {
    const { state } = await roundTrip(
      (root) => {
        root.querySelector("#save")?.addEventListener("click", () => {
          const name = root.querySelector<HTMLInputElement>("#name")?.value ?? "";
          root.querySelector("#list")?.insertAdjacentHTML("beforeend", `<li>${name}</li>`);
        });
      },
      async (root) => {
        await userEvent.click(root.querySelector("#name")!);
        await userEvent.keyboard("Ada");
        await userEvent.click(root.querySelector("label")!);
        await userEvent.click(root.querySelector("#size option[value=m]")!);
        await userEvent.click(root.querySelector("#save span")!);
      },
    );
    expect(state).toMatchObject({ name: "Ada", news: true, size: "m", items: ["Ada"] });
  });

  it("replays every committed select change the page reacts to", async () => {
    const { state } = await roundTrip(
      (root) => {
        root.querySelector("#size")?.addEventListener("change", (event) => {
          const value = (event.target as HTMLSelectElement).value;
          root.querySelector("#list")?.insertAdjacentHTML("beforeend", `<li>${value}</li>`);
        });
      },
      async (root) => {
        await userEvent.click(root.querySelector("#size option[value=m]")!);
        await userEvent.click(root.querySelector("#size option[value=s]")!);
      },
    );
    expect(state.items).toEqual(["m", "s"]);
  });

  it("types Enter in a textarea once, its handler running once on replay", async () => {
    const { actions, state } = await roundTrip(
      (root) => {
        root.querySelector("#notes")?.addEventListener("keydown", (event) => {
          if ((event as KeyboardEvent).key !== "Enter") return;
          root.querySelector("#list")?.insertAdjacentHTML("beforeend", "<li>line</li>");
        });
      },
      async (root) => {
        await userEvent.click(root.querySelector("#notes")!);
        await userEvent.keyboard("a{Enter}b");
      },
    );
    expect(actions).toEqual([{ t: "type", target: vid("notes001"), text: "a\nb", replace: true }]);
    expect(state).toMatchObject({ notes: "a\nb", items: ["line"] });
  });

  it("records an Enter the page cancels as a press after the typing", async () => {
    const { actions, state } = await roundTrip(
      (root) => {
        const notes = root.querySelector<HTMLTextAreaElement>("#notes")!;
        notes.addEventListener("keydown", (event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          root.querySelector("#list")?.insertAdjacentHTML("beforeend", `<li>${notes.value}</li>`);
          notes.value = "";
        });
      },
      async (root) => {
        await userEvent.click(root.querySelector("#notes")!);
        await userEvent.keyboard("hi{Enter}");
      },
    );
    expect(actions).toEqual([
      { t: "type", target: vid("notes001"), text: "hi", replace: true },
      { t: "press", key: "Enter", target: vid("notes001") },
    ]);
    expect(state).toMatchObject({ notes: "", items: ["hi"] });
  });

  it("records a field focused and left empty, for its focus and blur handlers", async () => {
    const { actions, state } = await roundTrip(
      (root) => {
        const name = root.querySelector<HTMLInputElement>("#name")!;
        name.addEventListener("focus", () => name.classList.add("open"));
        name.addEventListener("blur", () => name.classList.add("touched"));
      },
      async (root) => {
        await userEvent.click(root.querySelector("#name")!);
        await userEvent.click(root.querySelector("#empty")!);
      },
    );
    expect(actions).toEqual([
      { t: "focus", target: vid("name0001") },
      { t: "click", target: { fallback: { css: "#empty" } } },
    ]);
    expect(state.classes).toBe("open touched");
  });

  it("moves the focus a Tab moved", async () => {
    const recorded = mount(FORM);
    const { actions, stop } = record();
    await userEvent.click(recorded.querySelector("#name")!);
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(recorded.querySelector("#news"));
    stop();
    expect(actions).toEqual([
      { t: "press", key: "Tab", target: vid("name0001") },
      { t: "focus", target: vid("news0001") },
    ]);
    cleanups.splice(0).forEach((cleanup) => cleanup());
    const replayed = mount(FORM);
    await runSnapshot(document, { actions: structuredClone(actions) });
    expect(document.activeElement).toBe(replayed.querySelector("#news"));
  });
});

describe("recording in a frame", () => {
  it("streams the user's actions to the host until it stops recording", async () => {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("sandbox", "allow-scripts allow-forms");
    iframe.style.cssText = "width: 400px; height: 300px; border: 0";
    const messages: FrameMessage[] = [];
    const onMessage = (event: MessageEvent) => {
      const message = readFrameMessage(event, { source: iframe.contentWindow, frameId: FRAME_ID });
      if (!message) return;
      messages.push(message);
      if (message.type === "ready")
        postToFrame(iframe.contentWindow!, hostMessage(FRAME_ID, { type: "init" }));
    };
    window.addEventListener("message", onMessage);
    cleanups.push(() => {
      window.removeEventListener("message", onMessage);
      iframe.remove();
    });
    const config = JSON.stringify({
      seed: "rec1",
      deterministic: false,
      actions: [],
      record: true,
    });
    iframe.srcdoc =
      `<!doctype html><html ${SNAPSHOT_ATTRIBUTE}='${config}'><head><meta charset="utf-8">` +
      `<script>${engine}</script><script>${runtime}</script>` +
      "<style>body{margin:0} input{display:block;height:40px;width:200px;margin:0}</style></head>" +
      '<body><input data-vid="name0001"><input type="checkbox" data-vid="news0001"></body></html>';
    document.body.append(iframe);
    await vi.waitFor(() => expect(messages.some((m) => m.type === "recording")).toBe(true));

    await userEvent.click(iframe, { position: { x: 20, y: 20 } });
    await userEvent.keyboard("hello");
    await userEvent.click(iframe, { position: { x: 10, y: 60 } });
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.type === "recordedAction").at(-1)).toMatchObject({
        index: 1,
      }),
    );
    postToFrame(iframe.contentWindow!, hostMessage(FRAME_ID, { type: "stopRecording" }));
    await vi.waitFor(() =>
      expect(messages.filter((m) => m.type === "recording").at(-1)).toEqual(
        expect.objectContaining({ recording: false, count: 2, truncated: false }),
      ),
    );
    const latest = new Map<number, unknown>();
    for (const message of messages) {
      if (message.type === "recordedAction") latest.set(message.index, message.action);
    }
    expect([...latest.values()]).toEqual([
      { t: "type", target: vid("name0001"), text: "hello", replace: true },
      { t: "check", target: vid("news0001"), checked: true },
    ]);
  });
});
