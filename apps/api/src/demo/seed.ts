import "reflect-metadata";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { NestFactory } from "@nestjs/core";
import {
  addComponent,
  CommentBody,
  createComponent,
  DocId,
  pageSourceDoc,
  projectDoc,
  UserId,
  Vid,
  type Anchor,
  type PageSource,
} from "@virta/schema";
import { exportJobs, users, type Db } from "@virta/schema/db";
import { ProjectVersions } from "@virta/schema/db/project-versions";
import { RateLimitedError } from "@virta/schema/errors";
import { exportRequest, type ExportJobPayload } from "@virta/schema/queues";
import { and, eq } from "drizzle-orm";
import * as Y from "yjs";
import { AppModule } from "../app.module";
import { AliasesService } from "../assets/aliases.service";
import { AssetsService, type UploadInput } from "../assets/assets.service";
import { AuditService } from "../audit/audit.service";
import { MagicLinkService } from "../auth/magic-link.service";
import { RateLimiter } from "../auth/rate-limiter";
import { DocFlushService } from "../collab/doc-flush.service";
import { CommentsService } from "../comments/comments.service";
import { ComponentsService } from "../components/components.service";
import { loadConfig } from "../config/config";
import { DB } from "../db/db.module";
import { ExportService } from "../exports/export.service";
import { ConnectionsController, GitConnections } from "../git/connections.controller";
import { SaveSettings } from "../git/github-app";
import { enqueueSync } from "../git/sync.controller";
import { GitImportsService } from "../imports/git-imports.service";
import { InstanceRewriteService } from "../libraries/instance-rewrite.service";
import { LibrariesService } from "../libraries/libraries.service";
import { LinksService } from "../libraries/links.service";
import { PublishService } from "../libraries/publish.service";
import { PagesService } from "../pages/pages.service";
import { GuestsService } from "../projects/guests.service";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import { STORAGE } from "../storage/storage.module";
import { defaultNameFromEmail, UsersService } from "../users/users.service";
import { RestoreService } from "../versions/restore.service";
import { VersionsService } from "../versions/versions.service";
import { MembersService } from "../workspaces/members.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { buildAlto, altoSource, prepareProducts, screens, type Screen } from "./alto";
import { seedAltoLife, type Proof } from "./alto-life-seed";
import { altoLibrary } from "./alto-system";
import { altoWorkshop, completeAltoWorkshop } from "./alto-workshop";
import { buildBoard, palette } from "./board";
import { badge, catalog, screen, type Product } from "./content";
import { DemoWorkspaceService, people, slug } from "./workspace";
import type { ObjectStorage } from "@virta/schema/storage";
import type { Response } from "express";
import type { Redis } from "ioredis";

async function until(label: string, ready: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 240; attempt++) {
    if (await ready()) return;
    await delay(250);
  }
  throw new Error("Timed out waiting for " + label);
}
async function withinBudget<T>(run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof RateLimitedError)) throw error;
    await delay(error.retryAfterSeconds * 1000 + 100);
    return run();
  }
}

type Simulation = {
  app: {
    GITHUB_APP_ID: string;
    GITHUB_APP_PRIVATE_KEY: string;
    GITHUB_BASE_URL: string;
    GITHUB_API_URL: string;
  };
  fetch: () => typeof fetch;
  dispatch: (db: Db, storage: ObjectStorage, payload: ExportJobPayload) => Promise<void>;
};

export async function seedDemo(simulation: Simulation) {
  // Repeated rebuilds invite the same people and request sign-in links: lift the per-hour budgets.
  for (const name of ["INVITE_USER_LIMIT", "INVITE_WORKSPACE_LIMIT", "MAGIC_LINK_EMAIL_LIMIT"])
    process.env[name] = "100000";
  const config = loadConfig();
  if (
    config.NODE_ENV === "production" ||
    ![
      new URL(config.DATABASE_URL).hostname,
      new URL(config.REDIS_URL).hostname,
      new URL(config.S3_ENDPOINT).hostname,
      config.SMTP_HOST,
    ].every((host) => ["localhost", "127.0.0.1", "[::1]"].includes(host))
  )
    throw new Error("The demo requires local development services");
  // Resolve providers without starting the API’s global sweepers or retrying unrelated jobs.
  const app = await NestFactory.create(AppModule, {
    logger: ["error"],
    abortOnError: false,
  });
  const db = app.get<Db>(DB);
  const redis = app.get<Redis>(REDIS);
  const storage = app.get<ObjectStorage>(STORAGE);
  const rewrite = app.get(InstanceRewriteService);
  const flush = app.get(DocFlushService);
  const projects = app.get(ProjectsService);
  const audit = app.get(AuditService);
  const limiter = app.get(RateLimiter);

  async function edit<T>(
    id: string,
    user: string,
    apply: (doc: Y.Doc) => T,
    actor: "user" | "agent" = "user",
  ) {
    return db.transaction(async (tx) => {
      const { doc } = await rewrite.live(tx, id);
      try {
        const vector = Y.encodeStateVector(doc);
        const result = apply(doc);
        await rewrite.persist(tx, id, user, Y.encodeStateAsUpdate(doc, vector), actor);
        return result;
      } finally {
        doc.destroy();
      }
    });
  }
  async function asset(
    projectId: string,
    user: string,
    alias: string,
    kind: UploadInput["kind"],
    path: string,
  ) {
    const bytes = await readFile(new URL("../../../../" + path, import.meta.url));
    const service = app.get(AssetsService);
    const ticket = await service.requestUpload(
      {
        projectId,
        kind,
        mime:
          kind === "font" ? "font/woff2" : path.endsWith(".webp") ? "image/webp" : "image/svg+xml",
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        name: path.split("/").at(-1)!,
      },
      user,
      true,
    );
    if (ticket.status === "upload") {
      const result = await fetch(ticket.upload.url, {
        method: "PUT",
        headers: ticket.upload.headers,
        body: bytes,
      });
      if (!result.ok) throw new Error("Failed to upload " + alias);
    }
    const { id } = await service.confirm({ uploadId: ticket.uploadId }, user);
    await until(alias, async () => {
      const [row] = await service.statuses([id], user);
      if (row?.status === "rejected") throw new Error("Rejected " + alias);
      return row?.status === "ready";
    });
    await app.get(AliasesService).create(projectId, user, { alias, assetId: id });
    return id;
  }

  async function complete(job: { id: string }) {
    await until("export", async () => {
      const [row] = await db.select().from(exportJobs).where(eq(exportJobs.id, job.id));
      if (row?.status === "failed") throw new Error("Export failed: " + row.log);
      return row?.status === "succeeded";
    });
  }

  async function sync(
    id: string,
    user: string,
    product: keyof typeof catalog,
    versionId: string,
    options: ExportJobPayload["options"],
    proofs: Proof[],
  ) {
    // A Git job must never reach the shared BullMQ queue, even with a real app configured.
    class LocalGitExport extends ExportService {
      protected override dispatch(payload: ExportJobPayload) {
        return simulation.dispatch(db, storage, { ...payload, options });
      }
    }
    const key = randomBytes(32);
    const local = {
      ...config,
      ...simulation.app,
      GITHUB_APP_SLUG: "demo",
      GITHUB_APP_CLIENT_ID: "demo",
      GITHUB_APP_CLIENT_SECRET: "demo",
      GITHUB_APP_WEBHOOK_SECRET: "demo",
      GIT_ENCRYPTION_KEY: key.toString("hex"),
    };
    const controller = new ConnectionsController(
      app.get(GitImportsService),
      db,
      redis,
      local,
      new GitConnections(db, redis, local, projects, audit, limiter),
      audit,
    );
    const original = globalThis.fetch;
    try {
      globalThis.fetch = simulation.fetch();
      const installation = await controller.start(id, user);
      const state = new URL(installation.url).searchParams.get("state");
      if (!state) throw new Error("Missing installation state");
      let callback = "";
      await controller.setup({ state, installation_id: "12" }, user, {
        redirect(url: string) {
          callback = url;
        },
      } as Response);
      const authorization = new URL(callback).searchParams.get("state");
      if (!authorization) throw new Error("Missing authorization state");
      await controller.callback({ state: authorization, code: "demo" }, user);
      await controller.save(
        id,
        user,
        SaveSettings.parse({
          repo: "org/site",
          branch: "main",
          pathPrefix: product,
          exportProfile: "static",
          autoSync: false,
        }),
      );
      const service = new LocalGitExport(db, projects, redis, limiter, audit, flush, local);
      for (const proof of proofs)
        await complete(
          await withinBudget(() =>
            enqueueSync(db, service, id, proof.user, {
              versionId: proof.versionId,
              pullRequest: false,
            }),
          ),
        );
      await complete(
        await withinBudget(() =>
          enqueueSync(db, service, id, user, { versionId, pullRequest: proofs.length > 0 }),
        ),
      );
    } finally {
      globalThis.fetch = original;
    }
  }

  try {
    const admin = (await app.get(UsersService).findOrCreateByEmail(people.admin, "en")).id;
    const workspace = await new DemoWorkspaceService(db, app.get(WorkspacesService)).recreate(
      admin,
    );
    await db
      .update(users)
      .set({ name: "Maya Lin" })
      .where(and(eq(users.id, admin), eq(users.name, defaultNameFromEmail(people.admin))));
    const members = app.get(MembersService);
    const editor = (await members.add(workspace, admin, { email: people.editor, role: "editor" }))
      .userId;
    await members.add(workspace, admin, { email: people.viewer, role: "viewer" });
    const libraries = app.get(LibrariesService);
    const library = await libraries.create(workspace, admin, {
      name: "North Press",
      prefix: "press",
    });
    const shared = badge("press");
    await libraries.createComponentSource(library.id, shared.component.id, admin, shared.source);
    await edit(library.docId, admin, (doc) => {
      const draft = projectDoc(doc);
      palette(draft, "press");
      addComponent(draft, shared.component, "user");
    });
    await app
      .get(PublishService)
      .publish(library.id, admin, "Light and dark editorial colors and status labels");
    for (const product of Object.keys(catalog) as (keyof typeof catalog)[]) {
      const { name, review } = catalog[product];
      const { id, rootDocId } = await projects.create(workspace, admin, { name, slug: product });
      const guest = await app
        .get(GuestsService)
        .invite(id, admin, { email: people.guest, permission: "comment" });
      if (product === "post" || product === "relay")
        await app.get(LinksService).link(id, admin, library.id);
      const versions = app.get(VersionsService);
      const history = new ProjectVersions(db, (docId) => flush.flush(docId));
      const auto = () => history.captureProjectVersion(id, "auto", undefined, undefined, admin);
      async function page(source: PageSource, actor: "agent" | "user" = "user") {
        const { sourceDocId } = await app.get(PagesService).create(id, editor);
        await edit(
          sourceDocId,
          editor,
          (doc) => {
            const fields = pageSourceDoc(doc);
            for (const key of fields.fields) fields.replace(key, source[key], actor);
          },
          actor,
        );
        return DocId.parse(sourceDocId);
      }
      const instrument = () =>
        asset(
          id,
          admin,
          "instrument",
          "font",
          "apps/web/node_modules/@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2",
        );
      let proofs: Proof[] = [];
      async function showcase() {
        const kit = altoLibrary();
        const design = await libraries.create(workspace, admin, {
          name: "Alto Outdoors",
          prefix: "alto",
        });
        for (const { component, source } of kit)
          await libraries.createComponentSource(design.id, component.id, admin, source);
        await edit(design.docId, admin, (doc) => {
          const draft = projectDoc(doc);
          for (const { component } of kit) {
            const result = createComponent(draft, component, {}, "user");
            if (!result.ok) throw new Error("Cannot publish " + component.tag);
          }
        });
        await app
          .get(PublishService)
          .publish(design.id, admin, "Trail cards, navigation and booking controls");
        await app.get(LinksService).link(id, admin, design.id);
        const photo = await asset(
          id,
          admin,
          "dolomites",
          "image",
          "apps/site/public/dolomites.webp",
        );
        await asset(id, admin, "alto", "image", "scripts/fixtures/demo/alto.svg");
        const icon = (name: string) =>
          asset(id, admin, name, "icon", "scripts/fixtures/demo/" + name + ".svg");
        const assets = {
          photo,
          font: await instrument(),
          icons: { menu: await icon("menu"), arrow: await icon("arrow"), peak: await icon("peak") },
        };
        const sources = new Map<Screen, DocId>();
        for (const name of screens) sources.set(name, await page(altoSource(name, kit)));
        const addProducts = await prepareProducts(kit, page);
        const { site, workshop } = await edit(rootDocId, editor, (doc) => {
          const project = projectDoc(doc);
          const site = buildAlto(project, sources, assets);
          const workshop = altoWorkshop(
            project,
            UserId.parse(admin),
            UserId.parse(editor),
            photo,
            site.collectionId,
            design.id,
          );
          addProducts(project, site);
          return { site, workshop };
        });
        const options = await completeAltoWorkshop(workshop, {
          page,
          edit: (actor, apply) => edit(rootDocId, editor, (doc) => apply(projectDoc(doc)), actor),
          version: (name) =>
            name ? versions.create(id, editor, { name, description: review }) : auto(),
        });
        proofs = await seedAltoLife(app, {
          workspace,
          id,
          admin,
          editor,
          site,
          photo,
          options,
          page,
          auto,
          library: design.id,
          workshop: workshop.boardId,
          mcp: config.MCP_URL,
          upload: (name) =>
            asset(id, admin, name, "image", "scripts/fixtures/demo/" + name + ".svg"),
          edit: (user, actor, apply) =>
            edit(rootDocId, user, (doc) => apply(projectDoc(doc)), actor),
          download: async (run) => complete(await withinBudget(run)),
        });
        return { ...site, commentBoard: workshop.boardId, options };
      }
      async function paired(product: Product) {
        let font: string | undefined;
        if (product === "ridge") {
          await asset(id, admin, "ridge", "image", "scripts/fixtures/demo/ridge.svg");
          await asset(id, admin, "mark", "icon", "scripts/fixtures/demo/mark.svg");
          font = await instrument();
        }
        const status = product === "relay" ? badge("app") : undefined;
        if (status)
          await app.get(ComponentsService).create(id, status.component.id, editor, status.source);
        const sources: [string, string] = [
          await page(screen(product, false)),
          await page(screen(product, true)),
        ];
        const board = await edit(rootDocId, editor, (doc) =>
          buildBoard(projectDoc(doc), product, sources, admin, editor, font, status?.component),
        );
        const release = await versions.create(id, editor, {
          name: "Editorial review",
          description: review,
        });
        await edit(sources[0], admin, (doc) =>
          pageSourceDoc(doc).replace("managedCss", "main { max-width: 960px; }", "user"),
        );
        await auto();
        const restore = app.get(RestoreService);
        const request = randomUUID();
        await restore.restore(id, release.id, admin, request);
        await until("restore", async () => {
          const result = await restore.status(id, release.id, admin, request);
          if (result.status === "failed") throw new Error("Restore failed");
          return result.status === "ok";
        });
        return { ...board, commentBoard: board.boardId, options: undefined };
      }
      const { boardId, frameId, commentBoard, options } =
        product === "alto" ? await showcase() : await paired(product);
      const final = await versions.create(id, admin, { name: "Approved for release" });
      const comments = app.get(CommentsService);
      for (const resolved of [false, true]) {
        for (const inFrame of [false, true]) {
          const anchor: Anchor = inFrame
            ? {
                kind: "element",
                boardId,
                frameId,
                vid: Vid.parse("main0001"),
                rx: resolved ? 0.8 : 0.93,
                ry: 0.22,
                fallback: { x: 240, y: 510 },
              }
            : {
                kind: "board",
                boardId: commentBoard,
                x: resolved ? 420 : product === "alto" ? 790 : 140,
                y: product === "alto" ? 150 : 40,
              };
          const text = resolved
            ? inFrame
              ? "Does the return link go back to the first screen?"
              : "Is the latest copy ready for review?"
            : inFrame
              ? "Can we make this action easier to find on a phone?"
              : review;
          const thread = await comments.post(id, inFrame ? guest.userId : admin, {
            anchor,
            body: CommentBody.parse({
              nodes: [
                { type: "mention", userId: editor },
                { type: "text", text: " " + text },
              ],
            }),
          });
          const route = { projectId: id, threadId: thread.id };
          await comments.change({ ...route, commentId: thread.comment.id }, editor, {
            kind: "reaction",
            emoji: "👍",
            add: true,
          });
          const workshopReply = product === "alto" && !inFrame && !resolved;
          const reply = workshopReply
            ? "Walking time won the vote. Both options now show six hours before the date picker."
            : resolved
              ? inFrame
                ? "Yes, I checked the round trip."
                : "Yes, the edits are in the release version."
              : "I’ll bring this to our next usability session.";
          await comments.post(
            id,
            editor,
            {
              threadId: thread.id,
              body: { nodes: [{ type: "text", text: reply }] },
            },
            workshopReply ? "agent" : "user",
          );
          if (resolved) await comments.status(route, admin, "resolved");
        }
      }
      const download = exportRequest.parse({
        target: "download",
        profile: product === "relay" ? "vite" : "static",
        versionId: final.id,
        options,
      });
      await complete(
        await withinBudget(() => app.get(ExportService).enqueue(id, editor, download)),
      );
      await sync(id, admin, product, final.id, download.options, proofs);
      process.stdout.write(name + " ready\n");
    }
    await app.get(MagicLinkService).request({ email: people.admin, locale: "en", ip: "127.0.0.1" });
    process.stdout.write(
      `Demo: ${config.WEB_URL}/w/${slug}\nEmail: ${people.admin}\nPassword: none (magic link sent to Mailpit at http://localhost:${process.env.MAIL_UI_HOST_PORT ?? "8035"})\n`,
    );
  } finally {
    await app.close();
  }
}
