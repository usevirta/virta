import { expect, type APIRequestContext } from "@playwright/test";

const MAIL_API = `http://localhost:${process.env["MAIL_UI_HOST_PORT"] ?? "8035"}/api/v1`;

/** Waits for the sign-in email in Mailpit and returns the link it carries. */
export async function magicLinkFor(request: APIRequestContext, email: string): Promise<string> {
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
