import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { fakeCollab, projectFixture } from "../test/fake-collab";
import { createSubdocPool } from "./subdoc-pool";
import { SubdocPoolContext, usePageSource } from "./usePageSource";
import { useYValue } from "./useYValue";

const PAGE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

function StatusProbe({ docId }: { docId: string }) {
  const { status, denied, readOnly } = usePageSource(docId);
  return <output aria-label="state">{`${status}|${denied}|${readOnly}`}</output>;
}

function HtmlProbe({ docId, label }: { docId: string | null; label: string }) {
  const { source } = usePageSource(docId);
  const html = useYValue(source?.text("html") ?? null, () => source?.get("html") ?? "");
  return <output aria-label={label}>{html ?? "closed"}</output>;
}

async function setup(children: React.ReactNode) {
  const collab = fakeCollab(projectFixture(), { status: "synced" });
  const pool = createSubdocPool(collab.connect().openSubdoc, { graceMs: 100 });
  const screen = await render(<SubdocPoolContext value={pool}>{children}</SubdocPoolContext>);
  return { collab, pool, screen };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("usePageSource", () => {
  it("shares one subdocument between consumers and shows its live text", async () => {
    const { collab, screen } = await setup(
      <>
        <HtmlProbe docId={PAGE} label="frame" />
        <HtmlProbe docId={PAGE} label="editor" />
      </>,
    );
    expect(collab.subdocsOpened()).toEqual([PAGE]);

    collab.subdoc(PAGE)?.getText("html").insert(0, "<main></main>");
    await expect.element(screen.getByLabelText("frame")).toHaveTextContent("<main></main>");
    await expect.element(screen.getByLabelText("editor")).toHaveTextContent("<main></main>");
  });

  it("closes the subdocument a grace period after the last consumer unmounts", async () => {
    const { collab, screen } = await setup(<HtmlProbe docId={PAGE} label="frame" />);
    expect(collab.subdocsOpen()).toEqual([PAGE]);

    await screen.unmount();
    expect(collab.subdocsOpen()).toEqual([PAGE]);
    await wait(150);
    expect(collab.subdocsOpen()).toEqual([]);
    expect(collab.subdocsOpened()).toEqual([PAGE]);
  });

  it("opens nothing without a source document or outside a project", async () => {
    const { collab, screen } = await setup(<HtmlProbe docId={null} label="frame" />);
    await expect.element(screen.getByLabelText("frame")).toHaveTextContent("closed");
    expect(collab.subdocsOpened()).toEqual([]);

    const outside = await render(<HtmlProbe docId={PAGE} label="outside" />);
    await expect.element(outside.getByLabelText("outside")).toHaveTextContent("closed");
  });

  it("reflects the subdocument going offline and coming back", async () => {
    const { collab, screen } = await setup(<StatusProbe docId={PAGE} />);
    await expect.element(screen.getByLabelText("state")).toHaveTextContent("synced|false|false");

    collab.setSubdoc(PAGE, { status: "offline" });
    await expect.element(screen.getByLabelText("state")).toHaveTextContent("offline|false|false");

    collab.setSubdoc(PAGE, { status: "synced" });
    await expect.element(screen.getByLabelText("state")).toHaveTextContent("synced|false|false");
  });

  it("reflects the subdocument being denied or read-only", async () => {
    const { collab, screen } = await setup(<StatusProbe docId={PAGE} />);

    collab.setSubdoc(PAGE, { readOnly: true });
    await expect.element(screen.getByLabelText("state")).toHaveTextContent("synced|false|true");

    collab.setSubdoc(PAGE, { status: "offline", denied: true, readOnly: false });
    await expect.element(screen.getByLabelText("state")).toHaveTextContent("offline|true|false");
  });
});
