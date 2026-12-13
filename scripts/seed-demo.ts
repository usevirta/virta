import { seedDemo } from "../apps/api/src/demo/seed";
import { runExportJob } from "../apps/worker/src/jobs/export";
import { git } from "../apps/worker/src/jobs/git-sync.fixture";
import { demoRepository } from "./alto-life-git";

const app = {
  ...git,
  GITHUB_BASE_URL: "https://github.invalid",
  GITHUB_API_URL: "https://api.github.invalid",
};
await seedDemo({
  app,
  fetch() {
    const repository = demoRepository();
    return (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.href === app.GITHUB_BASE_URL + "/login/oauth/access_token")
        return Promise.resolve(Response.json({ access_token: "demo" }));
      if (url.origin !== app.GITHUB_API_URL)
        throw new Error("Unexpected destination during simulated sync");
      if (url.pathname === "/user/installations/12/repositories")
        return Promise.resolve(
          Response.json({
            repositories: [
              { id: 1, full_name: "org/site", default_branch: "main", permissions: { push: true } },
            ],
          }),
        );
      return repository(input, init);
    };
  },
  dispatch: (db, storage, payload) =>
    runExportJob(db, storage, payload, {
      git: app,
      origin: app.GITHUB_BASE_URL,
      signingKey: () => {
        throw new Error("Static exports do not use render keys");
      },
    }),
});
