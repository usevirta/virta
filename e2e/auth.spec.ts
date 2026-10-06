import { expect, test, type APIRequestContext } from "@playwright/test";

test.use({ locale: "en-US" });

const MAIL_API = `http://localhost:${process.env["MAIL_UI_HOST_PORT"] ?? "8035"}/api/v1`;

/** Waits for the sign-in email in Mailpit and returns the link it carries. */
async function magicLinkFor(request: APIRequestContext, email: string): Promise<string> {
  let text = "";
  await expect
    .poll(
      async () => {
        const search = await request.get(`${MAIL_API}/search`, {
          params: { query: `to:${email}` },
        });
        const { messages } = (await search.json()) as { messages: { ID: string }[] };
        const id = messages[0]?.ID;
        if (!id) return false;
        const message = await request.get(`${MAIL_API}/message/${id}`);
        text = ((await message.json()) as { Text: string }).Text;
        return true;
      },
      { message: "sign-in email arrives in Mailpit", timeout: 15_000 },
    )
    .toBe(true);
  const link = /https?:\/\/\S+\/auth\/magic-link\/verify\?token=[\w-]+/.exec(text)?.[0];
  if (!link) throw new Error("No sign-in link in the email");
  return link;
}

test("magic link sign-in, home and sign-out", async ({ page, request }) => {
  const email = `e2e-${Date.now()}@example.com`;

  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);

  await page.getByRole("textbox", { name: "Work email" }).fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  const title = page.getByRole("heading", { level: 1, name: "Check your inbox" });
  await expect(title).toBeVisible();
  await expect(title).toBeFocused();

  await page.goto(await magicLinkFor(request, email));
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { name: /^Welcome, / })).toBeVisible();

  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { level: 1, name: "Welcome back" })).toBeVisible();

  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
});

test("a failed OAuth callback is explained on the login screen", async ({ page }) => {
  await page.goto("/login?authError=oauth_denied");
  await expect(page.getByText("Sign-in was cancelled at the provider.")).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
});
