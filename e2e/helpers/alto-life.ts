import { expect, type APIRequestContext } from "@playwright/test";
import { tallyVotes, type ProjectDoc } from "@virta/schema";
import { API_URL, callTool, type Agent } from "./mcp";

export const printAliases = [
  "braies",
  "cime",
  "fanes",
  "hut",
  "puez",
  "sassolungo",
  "seceda",
  "siusi",
];

export async function checkAltoLife(
  request: APIRequestContext,
  client: Agent,
  workspace: string,
  projectId: string,
  state: Pick<ProjectDoc, "boards" | "pages">,
) {
  const boards = Object.values(state.boards);
  const pages = Object.values(state.pages);
  const whiteboards = [
    "Trail planning workshop",
    "Hiker journey map",
    "Brand moodboard",
    "Sprint retro",
  ].map((name) => boards.find((b) => b.name === name)!);
  const nodes = whiteboards.flatMap((board) => Object.values(board.nodes));
  expect(nodes.filter((n) => n.type === "sticky" && n.author)).toHaveLength(63);
  expect(nodes.filter((n) => n.type === "section")).toHaveLength(20);
  expect(nodes.filter((n) => n.type === "image")).toHaveLength(10);
  expect(
    nodes.filter((n) => n.type === "connector" && n.label && n.endCap === "arrow"),
  ).toHaveLength(38);
  expect(
    whiteboards.flatMap((b) => (b.voting && !b.voting.active ? [tallyVotes(b.voting).total] : [])),
  ).toEqual([6, 9, 9]);
  for (const [i, board] of whiteboards.entries()) {
    const response = await callTool<{ total: number }>(client, "board.get", {
      projectId,
      boardId: board.id,
      types: ["sticky"],
    });
    expect(response.total).toBe([12, 24, 3, 24][i]);
  }
  for (const name of ["Trails", "Guides", "Rifugi", "Prices"]) {
    const page = pages.find((p) => p.name === name)!;
    expect(Object.keys(page.datasets)).toHaveLength(12);
    const frames = Object.values(boards.find((b) => b.name === "Alto · Website")!.nodes).filter(
      (n) => n.type === "frame" && n.pageId === page.id,
    );
    expect(frames).toHaveLength(2);
    for (const frame of frames)
      if (frame.type === "frame") expect(page.datasets[frame.dataset!]).toBeDefined();
  }
  const members = await request.get(API_URL + "/workspaces/" + workspace + "/members");
  expect(members.ok()).toBe(true);
  const team = (await members.json()) as { role: string }[];
  expect(team.map((m) => m.role).sort()).toEqual([
    "admin",
    "editor",
    "editor",
    "editor",
    "viewer",
    "viewer",
  ]);
  const audit = await request.get(API_URL + "/workspaces/" + workspace + "/audit?limit=100");
  expect(audit.ok()).toBe(true);
  const { items } = (await audit.json()) as {
    items: {
      action: string;
      target: string;
      meta: { clientName: string; projectId: string; ok: boolean };
    }[];
  };
  const activity = items.filter((item) => item.meta.projectId === projectId);
  const sessions = activity.filter(
    (a) => a.action === "agent.session_start" && a.meta.clientName.endsWith(" Agent"),
  );
  expect(sessions.map((s) => s.meta.clientName).sort()).toEqual([
    "Desk Agent",
    "Desk Agent",
    "Review Agent",
    "Review Agent",
  ]);
  expect(
    activity.filter(
      (a) => a.action === "agent.action" && a.target === "comment.reply" && a.meta.ok,
    ),
  ).toHaveLength(4);
  const downloads = activity.filter((a) => a.action === "export.create" && a.target);
  expect(downloads).toHaveLength(3);
  for (const job of downloads) {
    const response = await request.get(
      API_URL + "/projects/" + projectId + "/exports/" + job.target,
    );
    expect(await response.json()).toMatchObject({ status: "succeeded" });
  }
}
