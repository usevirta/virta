import { generateKeyPairSync } from "node:crypto";

export const git = {
  GITHUB_APP_ID: "123",
  GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString(),
};
export const head = "a".repeat(40),
  parent = "b".repeat(40),
  folder = "c".repeat(40),
  root = "d".repeat(40),
  commit = "e".repeat(40);
export function mockGithub(latest: string | null = null, moved = false) {
  const calls: { path: string; method: string; body: unknown }[] = [];
  let reads = 0;
  const fetchFn: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const path = url.pathname.replace("/repos/org/site", "");
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ path: path + url.search, method: init?.method ?? "GET", body });
    const reply = (value: unknown) => Promise.resolve(Response.json(value));
    switch (path) {
      case "/app/installations/12/access_tokens":
        return reply({ token: "test", expires_at: "2030-01-01T00:00:00Z" });
      case "/git/ref/heads/main":
        return reply({ object: { sha: reads++ && moved ? commit : head } });
      case "/commits":
        return reply(latest ? [{ sha: latest }] : []);
      case "/git/commits/" + head:
        return reply({ tree: { sha: parent } });
      case "/git/trees":
        return reply({
          sha: body && typeof body === "object" && "base_tree" in body ? root : folder,
        });
      case "/git/blobs":
        return reply({ sha: "1".repeat(40) });
      case "/git/commits":
        return reply({ sha: commit });
      case "/git/refs/heads/main":
      case "/git/refs":
        return reply({ object: { sha: commit } });
      case "/pulls":
        return reply({ number: 42 });
      default:
        throw new Error("Unexpected GitHub request");
    }
  };
  return { fetchFn, calls };
}
