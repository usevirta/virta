import { createHash, createHmac, generateKeyPairSync } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";

/**
 * An in-memory stand-in for GitHub: the GitHub App install and OAuth hand-off, the REST subset
 * the API and the worker use to push a folder, and admin routes the tests use to seed
 * repositories, push "external" commits and merge pull requests.
 */

export const FAKE_GITHUB_PORT = Number(process.env["FAKE_GITHUB_PORT"] ?? 3191);
export const FAKE_GITHUB_ORIGIN = `http://localhost:${FAKE_GITHUB_PORT}`;
export const FAKE_GITHUB_INSTALLATION = "12";
export const FAKE_GITHUB_WEBHOOK_SECRET = "e2e-github-webhook-secret";

/** Environment that points the API and the worker at the fake. */
export function fakeGithubEnv() {
  return {
    GITHUB_APP_ID: "123",
    GITHUB_APP_SLUG: "virta-e2e",
    GITHUB_APP_CLIENT_ID: "e2e-client",
    GITHUB_APP_CLIENT_SECRET: "e2e-client-secret",
    GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString()
      .replaceAll("\n", "\\n"),
    GITHUB_APP_WEBHOOK_SECRET: FAKE_GITHUB_WEBHOOK_SECRET,
    GIT_ENCRYPTION_KEY: "ab".repeat(32),
    GITHUB_BASE_URL: FAKE_GITHUB_ORIGIN,
    GITHUB_API_URL: `${FAKE_GITHUB_ORIGIN}/api`,
  };
}

type Files = Map<string, string>;
type Commit = {
  sha: string;
  tree: string;
  parents: string[];
  message: string;
  author: string;
};
type Pull = { number: number; head: string; base: string; title: string; merged: boolean };
type Repo = {
  fullName: string;
  defaultBranch: string;
  refs: Map<string, string>;
  pulls: Pull[];
};

const sha1 = (text: string) => createHash("sha1").update(text).digest("hex");

class Store {
  readonly blobs = new Map<string, string>();
  /** A tree is the flat map of every file below it, keyed by its content hash. */
  readonly trees = new Map<string, Files>();
  readonly commits = new Map<string, Commit>();
  readonly repos = new Map<string, Repo>();
  private counter = 0;

  blob(content: string) {
    const sha = sha1("blob\0" + content);
    this.blobs.set(sha, content);
    return sha;
  }
  tree(files: Files) {
    const sha = sha1(
      "tree\0" +
        [...files]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([path, blob]) => path + "\0" + blob)
          .join("\n"),
    );
    this.trees.set(sha, new Map(files));
    return sha;
  }
  commit(tree: string, parents: string[], message: string, author: string) {
    // The counter keeps two otherwise identical commits distinct, as real timestamps would.
    const sha = sha1(`commit\0${tree}\0${parents.join(",")}\0${message}\0${this.counter++}`);
    this.commits.set(sha, { sha, tree, parents, message, author });
    return sha;
  }
  files(treeSha: string) {
    const files = this.trees.get(treeSha);
    if (!files) throw new HttpError(404);
    return files;
  }
  repo(name: string) {
    const repo = this.repos.get(name);
    if (!repo) throw new HttpError(404);
    return repo;
  }
  head(repo: Repo, branch: string) {
    const sha = repo.refs.get(branch);
    if (!sha) throw new HttpError(404);
    return sha;
  }
  commitAt(sha: string) {
    const commit = this.commits.get(sha);
    if (!commit) throw new HttpError(404);
    return commit;
  }
  /** Every commit reachable from `sha`, newest first. */
  history(sha: string) {
    const seen = new Set<string>();
    const order: Commit[] = [];
    const queue = [sha];
    while (queue.length) {
      const next = queue.shift()!;
      if (seen.has(next)) continue;
      seen.add(next);
      const commit = this.commitAt(next);
      order.push(commit);
      queue.push(...commit.parents);
    }
    return order;
  }
  seed(fullName: string, defaultBranch: string) {
    const readme = this.tree(new Map([["README.md", this.blob("# " + fullName + "\n")]]));
    const first = this.commit(readme, [], "Initial commit", "seed");
    const repo: Repo = {
      fullName,
      defaultBranch,
      refs: new Map([[defaultBranch, first]]),
      pulls: [],
    };
    this.repos.set(fullName, repo);
    return repo;
  }
}

class HttpError extends Error {
  constructor(readonly status: number) {
    super(String(status));
  }
}

const under = (files: Files, prefix: string) =>
  new Map([...files].filter(([path]) => path.startsWith(prefix + "/")));
const sameFiles = (a: Files, b: Files) =>
  a.size === b.size && [...a].every(([path, blob]) => b.get(path) === blob);

type Json = Record<string, unknown>;
const text = (value: unknown) => (typeof value === "string" ? value : "");

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? (JSON.parse(raw) as Json) : {};
}

export function createFakeGithub(store = new Store()) {
  const apiUrl = process.env["API_URL"] ?? `http://localhost:${process.env["API_PORT"] ?? 3101}`;

  function treeEntries(files: Files) {
    const children = new Map<string, { type: "blob" | "tree"; sha: string }>();
    const groups = new Map<string, Files>();
    for (const [path, blob] of files) {
      const slash = path.indexOf("/");
      if (slash < 0) {
        children.set(path, { type: "blob", sha: blob });
        continue;
      }
      const dir = path.slice(0, slash);
      const group = groups.get(dir) ?? new Map<string, string>();
      group.set(path.slice(slash + 1), blob);
      groups.set(dir, group);
    }
    for (const [dir, group] of groups) children.set(dir, { type: "tree", sha: store.tree(group) });
    return [...children].map(([path, entry]) => ({ path, mode: "100644", ...entry }));
  }

  function buildTree(body: Json) {
    const base = text(body["base_tree"]);
    const files: Files = base ? new Map(store.files(base)) : new Map<string, string>();
    const entries = (body["tree"] as Json[] | undefined) ?? [];
    for (const entry of entries) {
      const path = text(entry["path"]);
      if (entry["type"] === "tree") {
        for (const key of under(files, path).keys()) files.delete(key);
        for (const [rel, blob] of store.files(text(entry["sha"])))
          files.set(path + "/" + rel, blob);
      } else {
        const content = entry["content"];
        files.set(path, typeof content === "string" ? store.blob(content) : text(entry["sha"]));
      }
    }
    return store.tree(files);
  }

  function handleApi(
    method: string,
    path: string,
    query: URLSearchParams,
    body: Json,
  ): [number, unknown] {
    if (/^\/app\/installations\/\d+\/access_tokens$/.test(path))
      return [201, { token: "e2e-installation-token", expires_at: "2099-01-01T00:00:00Z" }];
    if (/^\/user\/installations\/(\d+)\/repositories$/.test(path)) {
      const page = Number(query.get("page") ?? 1);
      const repositories =
        page > 1
          ? []
          : [...store.repos.values()].map((repo, index) => ({
              id: index + 1,
              full_name: repo.fullName,
              default_branch: repo.defaultBranch,
              permissions: { push: true, pull: true },
            }));
      return [200, { repositories }];
    }
    let match = /^\/repos\/([^/]+\/[^/]+)\/(.*)$/.exec(path);
    if (!match) throw new HttpError(404);
    const repo = store.repo(match[1]!);
    const rest = match[2]!;
    if ((match = /^git\/ref\/heads\/(.+)$/.exec(rest)))
      return [200, { object: { sha: store.head(repo, match[1]!) } }];
    if (rest === "commits") {
      const from = query.get("sha") ?? store.head(repo, repo.defaultBranch);
      const prefix = query.get("path");
      const limit = Number(query.get("per_page") ?? 30);
      const changed = store.history(from).filter((commit) => {
        if (!prefix) return true;
        const here = under(store.files(commit.tree), prefix);
        const parent = commit.parents[0];
        const before = parent
          ? under(store.files(store.commitAt(parent).tree), prefix)
          : new Map<string, string>();
        return !sameFiles(here, before);
      });
      return [200, changed.slice(0, limit).map(({ sha }) => ({ sha }))];
    }
    if ((match = /^compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/.exec(rest))) {
      const [base, head] = [match[1]!, match[2]!];
      if (base === head) return [200, { status: "identical" }];
      const ahead = store.history(head).some((commit) => commit.sha === base);
      const behind = store.history(base).some((commit) => commit.sha === head);
      return [200, { status: ahead ? "ahead" : behind ? "behind" : "diverged" }];
    }
    if ((match = /^git\/commits\/([0-9a-f]{40})$/.exec(rest)))
      return [200, { sha: match[1], tree: { sha: store.commitAt(match[1]!).tree } }];
    if ((match = /^git\/trees\/([0-9a-f]{40})$/.exec(rest)))
      return [200, { sha: match[1], truncated: false, tree: treeEntries(store.files(match[1]!)) }];
    if (method === "POST" && rest === "git/blobs") {
      const content = Buffer.from(text(body["content"]), "base64").toString("latin1");
      return [201, { sha: store.blob(content) }];
    }
    if (method === "POST" && rest === "git/trees") return [201, { sha: buildTree(body) }];
    if (method === "POST" && rest === "git/commits") {
      const author = (body["author"] as Json | undefined) ?? {};
      const sha = store.commit(
        text(body["tree"]),
        (body["parents"] as string[] | undefined) ?? [],
        text(body["message"]),
        text(author["email"]),
      );
      return [201, { sha }];
    }
    if (method === "POST" && rest === "git/refs") {
      const ref = text(body["ref"]).replace(/^refs\/heads\//, "");
      repo.refs.set(ref, text(body["sha"]));
      return [201, { object: { sha: text(body["sha"]) } }];
    }
    if (method === "PATCH" && (match = /^git\/refs\/heads\/(.+)$/.exec(rest))) {
      const current = store.head(repo, match[1]!);
      const next = text(body["sha"]);
      if (body["force"] !== true && !store.history(next).some((c) => c.sha === current))
        throw new HttpError(422);
      repo.refs.set(match[1]!, next);
      return [200, { object: { sha: next } }];
    }
    if (method === "POST" && rest === "pulls") {
      const pull: Pull = {
        number: repo.pulls.length + 1,
        head: text(body["head"]),
        base: text(body["base"]),
        title: text(body["title"]),
        merged: false,
      };
      repo.pulls.push(pull);
      return [201, { number: pull.number }];
    }
    throw new HttpError(404);
  }

  async function webhook(event: string, payload: unknown) {
    const raw = JSON.stringify(payload);
    const response = await fetch(`${apiUrl}/git/github/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": event,
        "x-github-delivery": crypto.randomUUID(),
        "x-hub-signature-256":
          "sha256=" + createHmac("sha256", FAKE_GITHUB_WEBHOOK_SECRET).update(raw).digest("hex"),
      },
      body: raw,
    });
    return response.status;
  }

  async function handleAdmin(method: string, path: string, body: Json): Promise<[number, unknown]> {
    if (method === "POST" && path === "/__admin/reset") {
      store.repos.clear();
      const repo = store.seed(text(body["repo"]), text(body["branch"]) || "main");
      return [200, { sha: repo.refs.get(repo.defaultBranch) }];
    }
    const match = /^\/__admin\/repos\/([^/]+\/[^/]+)$/.exec(path);
    if (!match) throw new HttpError(404);
    const repo = store.repo(match[1]!);
    const branch = (b: unknown) => text(b) || repo.defaultBranch;
    if (method === "GET") {
      const head = store.head(repo, repo.defaultBranch);
      return [
        200,
        {
          head,
          branches: [...repo.refs.keys()],
          pulls: repo.pulls,
          files: Object.fromEntries(
            [...store.files(store.commitAt(head).tree)].map(([name, blob]) => [
              name,
              store.blobs.get(blob),
            ]),
          ),
          commits: store
            .history(head)
            .map(({ sha, message, author }) => ({ sha, message, author })),
        },
      ];
    }
    if (method === "POST" && body["action"] === "commit") {
      // A commit pushed outside Virta, directly onto the branch.
      const name = branch(body["branch"]);
      const parent = store.head(repo, name);
      const files = new Map(store.files(store.commitAt(parent).tree));
      files.set(text(body["file"]), store.blob(text(body["content"])));
      const sha = store.commit(store.tree(files), [parent], text(body["message"]), "someone-else");
      repo.refs.set(name, sha);
      return [200, { sha }];
    }
    if (method === "POST" && body["action"] === "merge") {
      const pull = repo.pulls.find((item) => item.number === Number(body["number"]));
      if (!pull) throw new HttpError(404);
      const head = store.head(repo, pull.head);
      const parent = store.head(repo, pull.base);
      const merge = store.commit(
        store.commitAt(head).tree,
        [parent, head],
        `Merge pull request #${pull.number}`,
        "github",
      );
      repo.refs.set(pull.base, merge);
      pull.merged = true;
      const status = await webhook("pull_request", {
        action: "closed",
        installation: { id: Number(FAKE_GITHUB_INSTALLATION) },
        repository: { full_name: repo.fullName },
        pull_request: {
          number: pull.number,
          merged: true,
          merge_commit_sha: merge,
          head: { ref: pull.head, sha: head },
          base: { ref: pull.base },
        },
      });
      return [200, { sha: merge, webhook: status }];
    }
    throw new HttpError(404);
  }

  return createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const url = new URL(req.url ?? "/", FAKE_GITHUB_ORIGIN);
      const method = req.method ?? "GET";
      const send = (status: number, value: unknown) =>
        res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
      try {
        const path = url.pathname;
        if (path === "/health") return send(200, { ok: true });
        if (/^\/apps\/[^/]+\/installations\/new$/.test(path)) {
          const target = new URL("/git/github/setup", apiUrl);
          target.searchParams.set("state", url.searchParams.get("state") ?? "");
          target.searchParams.set("installation_id", FAKE_GITHUB_INSTALLATION);
          return void res.writeHead(302, { location: target.href }).end();
        }
        if (path === "/login/oauth/authorize") {
          const target = new URL(url.searchParams.get("redirect_uri") ?? "");
          target.searchParams.set("code", "e2e-oauth-code");
          target.searchParams.set("state", url.searchParams.get("state") ?? "");
          return void res.writeHead(302, { location: target.href }).end();
        }
        if (path === "/login/oauth/access_token") return send(200, { access_token: "e2e-user" });
        const body = method === "GET" ? {} : await readBody(req);
        if (path.startsWith("/__admin/")) {
          const [status, value] = await handleAdmin(method, path, body);
          return send(status, value);
        }
        if (path.startsWith("/api/")) {
          const [status, value] = handleApi(method, path.slice(4), url.searchParams, body);
          return send(status, value);
        }
        return send(404, {});
      } catch (error) {
        return send(error instanceof HttpError ? error.status : 500, { message: String(error) });
      }
    })();
  });
}

/** The test-side handle on a running fake. */
export function fakeGithub() {
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const response = await fetch(FAKE_GITHUB_ORIGIN + path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`Fake GitHub ${method} ${path}: ${response.status}`);
    return (await response.json()) as T;
  };
  return {
    /** Replaces every repository with one fresh repository. */
    reset: (repo: string, branch = "main") =>
      call<{ sha: string }>("POST", "/__admin/reset", { repo, branch }),
    repo: (repo: string) =>
      call<{
        head: string;
        branches: string[];
        pulls: { number: number; head: string; base: string; title: string; merged: boolean }[];
        files: Record<string, string>;
        commits: { sha: string; message: string; author: string }[];
      }>("GET", `/__admin/repos/${repo}`),
    externalCommit: (repo: string, file: string, content: string, message: string) =>
      call<{ sha: string }>("POST", `/__admin/repos/${repo}`, {
        action: "commit",
        file,
        content,
        message,
      }),
    mergePull: (repo: string, number: number) =>
      call<{ sha: string; webhook: number }>("POST", `/__admin/repos/${repo}`, {
        action: "merge",
        number,
      }),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = createFakeGithub().listen(FAKE_GITHUB_PORT);
  process.once("SIGTERM", () => {
    server.close();
    process.exit(0);
  });
}
