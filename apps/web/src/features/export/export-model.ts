import { createPagePathAllocator } from "@virta/schema";
import { z } from "zod";

export const versions = z.object({
  items: z.array(
    z.object({ id: z.uuid(), name: z.string().nullable(), createdAt: z.iso.datetime() }),
  ),
  nextCursor: z.string().nullable(),
});
export const choices = z.object({
  publicAssets: z.boolean(),
  pages: z.array(
    z.object({ id: z.string(), name: z.string(), kind: z.string(), datasets: z.array(z.string()) }),
  ),
  starts: z.array(z.object({ boardId: z.string(), startId: z.string(), name: z.string() })),
});
export const job = z.object({
  status: z.enum(["queued", "running", "failed", "succeeded"]),
  log: z.string(),
  url: z.url({ protocol: /^https?$/ }).nullable(),
});

export type Profile = "static" | "vite" | "agent";
export function exportBody(
  profile: Profile,
  version: string,
  options: z.infer<typeof choices>,
  settings: {
    strip: boolean;
    resolve: boolean;
    datasets: Record<string, string>;
    links: boolean;
    comments: boolean;
    assets: "local" | "public";
    start: string;
  },
) {
  const start = options.starts.find((s) => s.boardId + "/" + s.startId === settings.start);
  const datasets = Object.fromEntries(
    options.pages.flatMap(({ id, datasets }) => {
      const value = settings.datasets[id] ?? datasets[0];
      return value && datasets.includes(value) ? [[id, value]] : [];
    }),
  );
  return {
    profile,
    versionId: version || null,
    target: "download",
    options: {
      keepVids: !settings.strip,
      datasets: settings.resolve ? datasets : {},
      staticLinks: profile === "static" && settings.links,
      includeComments: profile === "agent" && settings.comments,
      assetMode: options.publicAssets ? settings.assets : "local",
      ...(profile === "static" && start
        ? { mainFlow: { boardId: start.boardId, startId: start.startId } }
        : {}),
    },
  };
}

export function preview(
  profile: Profile,
  local: boolean,
  comments: boolean,
  pages: z.infer<typeof choices>["pages"],
) {
  const allocate = createPagePathAllocator();
  const site = profile === "static";
  const prefix = site ? "" : "src/";
  return [
    ...(site ? ["index.html", "_pages.html"] : ["package.json", "vite.config.js"]),
    ...(pages.some((p) => p.kind !== "email") ? [prefix + "pages/"] : []),
    ...(pages.some((p) => p.kind === "email") ? ["emails/"] : []),
    ...pages
      .slice()
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((page) => (page.kind === "email" ? "" : prefix) + allocate(page).path),
    ...(local ? [site ? "assets/" : "public/assets/"] : []),
    prefix + "components/index.js",
    prefix + "tokens/tokens.css",
    "flows.json",
    "virta.json",
    ...(profile === "agent"
      ? [
          "AGENTS.md",
          "CLAUDE.md",
          "design/flows.md",
          "design/states.md",
          "design/screens/",
          ...(comments ? ["design/comments.md"] : []),
        ]
      : []),
  ];
}

export type FileNode = { name: string; path: string; children: Map<string, FileNode> };
export function fileTree(paths: string[]) {
  const root = new Map<string, FileNode>();
  for (const path of paths) {
    let nodes = root,
      full = "";
    for (const name of path.split("/").filter(Boolean)) {
      full += name;
      const node: FileNode = nodes.get(name) ?? { name, path: full, children: new Map() };
      nodes.set(name, node);
      nodes = node.children;
      full += "/";
    }
  }
  return root;
}
