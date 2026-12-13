import { createHash } from "node:crypto";
import { head, mockGithub, parent } from "../apps/worker/src/jobs/git-sync.fixture";

// The worker fixture models one push. Carry the main ref across successive jobs on
// the same installation, leaving it untouched when a review branch is created.
export function demoRepository(): typeof fetch {
  const mock = mockGithub();
  let tip = head;
  return (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const reply = (value: unknown) => Promise.resolve(Response.json(value));
    const body = typeof init?.body === "string" ? init.body : "";
    switch (path) {
      case "/repos/org/site/git/ref/heads/main":
        return reply({ object: { sha: tip } });
      case "/repos/org/site/git/commits/" + tip:
        return reply({ tree: { sha: parent } });
      case "/repos/org/site/git/commits":
        return reply({ sha: createHash("sha1").update(body).digest("hex") });
      case "/repos/org/site/git/refs/heads/main": {
        const ref = JSON.parse(body) as { sha: string };
        tip = ref.sha;
        return reply({ object: ref });
      }
      default:
        return mock.fetchFn(input, init);
    }
  };
}
