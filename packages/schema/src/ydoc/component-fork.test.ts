import { describe, expect, it } from "vitest";
import { projectFixture } from "../doc/fixtures";
import { ComponentId } from "../doc/ids";
import { applyEdits } from "../vid/edits";
import {
  forkComponent,
  forkName,
  forkTag,
  refreshPartVids,
  replaceInstanceTag,
  unforkComponent,
} from "./component-fork";
import { createComponent, readComponent } from "./component-ops";
import { createProjectDoc, projectDoc, type ProjectDocAccessor } from "./project-doc";

const BUTTON = ComponentId.parse("button000001");
const COPY = ComponentId.parse("button000002");
const OTHER = ComponentId.parse("button000003");

function setup(): ProjectDocAccessor {
  const project = projectDoc(
    createProjectDoc({ settings: projectFixture.meta.settings, libraryPrefix: "v" }, "system"),
  );
  const created = createComponent(
    project,
    {
      id: BUTTON,
      tag: "v-button",
      name: "Button",
      category: "Actions",
      props: [{ name: "label", type: "string", default: "Send" }],
      slots: [{ name: "" }],
      variants: [{ name: "variant", values: ["primary", "ghost"] }],
    },
    {},
    "user",
  );
  if (!created.ok) throw new Error(created.error);
  return project;
}

const PAGE =
  '<main data-vid="mmmmmmmm">\n' +
  '  <v-button variant="ghost" data-vid="aaaaaaaa">One</v-button>\n' +
  '  <v-button data-vid="bbbbbbbb"><b data-vid="cccccccc">Two</b></v-button>\n' +
  "</main>";

describe("component fork", () => {
  it("creates a copy of the master with a unique tag", () => {
    const project = setup();
    expect(forkTag(project, "v-button")).toBe("v-button-copy");
    // A tag a linked library uses is taken too.
    expect(forkTag(project, "v-button", { otherTags: ["v-button-copy"] })).toBe("v-button-copy-2");

    const forked = forkComponent(project, BUTTON, { id: COPY, tag: "v-button-copy" }, {}, "user");
    expect(forked.ok).toBe(true);
    const copy = readComponent(project, COPY)!;
    const master = readComponent(project, BUTTON)!;
    expect(copy).toMatchObject({
      tag: "v-button-copy",
      name: "Button copy",
      category: "Actions",
      props: master.props,
      slots: master.slots,
      variants: master.variants,
      encapsulation: "light",
    });
    expect(forkTag(project, "v-button")).toBe("v-button-copy-2");
    // The tag is checked like any new one.
    expect(forkComponent(project, BUTTON, { id: OTHER, tag: "v-button-copy" }, {}, "user")).toEqual(
      { ok: false, error: "taken" },
    );
    expect(forkComponent(project, OTHER, { id: COPY, tag: "v-x" }, {}, "user")).toEqual({
      ok: false,
      error: "not_found",
    });
  });

  it("takes a copy back, freeing its tag for a retry", () => {
    const project = setup();
    expect(forkComponent(project, BUTTON, { id: COPY, tag: "v-button-copy" }, {}, "user").ok).toBe(
      true,
    );
    expect(unforkComponent(project, COPY, "user")).toEqual({ ok: true });
    expect(readComponent(project, COPY)).toBeNull();
    expect(forkTag(project, "v-button")).toBe("v-button-copy");
    expect(forkComponent(project, BUTTON, { id: COPY, tag: "v-button-copy" }, {}, "user").ok).toBe(
      true,
    );
    expect(unforkComponent(project, OTHER, "user")).toEqual({ ok: false, error: "not_found" });
  });

  it("names the copy after the words its tag adds", () => {
    expect(forkName({ name: "Button", tag: "v-button" }, "v-button-big-checkout")).toBe(
      "Button big checkout",
    );
    expect(forkName({ name: "Button", tag: "v-button" }, "v-cta")).toBe("Button copy");
  });

  it("replaces only the target instance", () => {
    const edits = replaceInstanceTag(PAGE, "bbbbbbbb", "v-button-checkout")!;
    expect(applyEdits(PAGE, edits)).toBe(
      '<main data-vid="mmmmmmmm">\n' +
        '  <v-button variant="ghost" data-vid="aaaaaaaa">One</v-button>\n' +
        '  <v-button-checkout data-vid="bbbbbbbb"><b data-vid="cccccccc">Two</b></v-button-checkout>\n' +
        "</main>",
    );
    expect(replaceInstanceTag(PAGE, "zzzzzzzz", "v-x")).toBeNull();
    // A nested instance of the same tag keeps its own tags.
    const nested = '<v-box data-vid="aaaaaaaa"><v-box data-vid="bbbbbbbb"></v-box></v-box >';
    expect(applyEdits(nested, replaceInstanceTag(nested, "aaaaaaaa", "v-pane")!)).toBe(
      '<v-pane data-vid="aaaaaaaa"><v-box data-vid="bbbbbbbb"></v-box></v-pane >',
    );
  });
});

describe("refreshPartVids", () => {
  const source = {
    template:
      '<button data-vid="aaaaaaa1" class="btn virta-aaaaaaa1"><slot data-vid="bbbbbbb2"></slot></button>',
    css: ".virta-aaaaaaa1{border-radius:12px}\n.btn{color:red}",
    js: "",
  };

  it("gives the copy its own vids in the template and the rules that use them", () => {
    const next = ["cccccccc", "dddddddd"];
    const copy = refreshPartVids(source, () => next.shift()!);
    expect(copy.template).toBe(
      '<button data-vid="cccccccc" class="btn virta-cccccccc"><slot data-vid="dddddddd"></slot></button>',
    );
    expect(copy.css).toBe(".virta-cccccccc{border-radius:12px}\n.btn{color:red}");
  });

  it("never reuses a vid of the template", () => {
    const next = ["aaaaaaa1", "eeeeeeee", "bbbbbbb2", "ffffffff"];
    const copy = refreshPartVids(source, () => next.shift()!);
    expect(copy.template).toContain('data-vid="eeeeeeee"');
    expect(copy.template).toContain('data-vid="ffffffff"');
  });
});
