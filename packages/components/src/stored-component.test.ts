import {
  ComponentId,
  createComponent,
  createProjectDoc,
  projectDoc,
  readComponent,
  toY,
  yShape,
} from "@virta/schema";
import { describe, expect, it } from "vitest";
import { compileComponents } from "./definition";

type Settable = { set(key: string, value: unknown): void };

describe("components read from a project document", () => {
  it("still render when peers stored props or axes the engine refuses, without writing", () => {
    const project = projectDoc(
      createProjectDoc(
        {
          settings: {
            breakpoints: [{ id: "desktop", name: "Desktop", width: 1280 }],
            defaultBreakpointId: "desktop",
            visualEditor: { writeTailwind: false },
          },
          libraryPrefix: "v",
        },
        "system",
      ),
    );
    const created = createComponent(
      project,
      {
        id: ComponentId.parse("comp00000001"),
        tag: "v-button",
        name: "Button",
        props: [{ name: "label", type: "string", default: "Go" }],
        variants: [{ name: "size", values: ["sm", "lg"] }],
      },
      {},
      "user",
    );
    if (!created.ok) throw new Error(created.error);
    const id = ComponentId.parse(created.component.id);
    const stored = project.library.record("components")?.at(id)?.y;
    // A peer writes items whose names are host attributes the engine reserves.
    (stored?.get("propItems") as Settable).set(
      "badprop00001",
      toY({ name: "class", type: "string", order: "a" }, yShape.object({})),
    );
    (stored?.get("variantItems") as Settable).set(
      "badaxis00001",
      toY({ name: "onclick", values: ["x"], order: "a" }, yShape.object({})),
    );

    let writes = 0;
    project.doc.on("update", () => writes++);
    const component = readComponent(project, id);
    expect(writes).toBe(0);
    expect(component?.props.map((prop) => prop.name)).toEqual(["label"]);
    expect(component?.variants?.map((axis) => axis.name)).toEqual(["size"]);

    const { components, diagnostics } = compileComponents([
      { ...component, template: "<button>{{label}}</button>" },
    ]);
    expect(diagnostics.filter((d) => d.code === "invalid_definition")).toEqual([]);
    expect(components.get("v-button")?.observedAttributes).toEqual(["label", "size"]);
  });
});
