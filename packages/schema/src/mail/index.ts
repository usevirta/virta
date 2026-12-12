import { lookup } from "node:dns/promises";
import { createTransport } from "nodemailer";
import { z } from "zod";
export const smtpEnvShape = {
  SMTP_HOST: z.string().min(1),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: z.stringbool().default(false),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASSWORD: z.string().min(1).optional(),
  SMTP_FROM: z.string().min(1),
};
const SmtpConfig = z.object(smtpEnvShape);
export type SmtpConfig = z.infer<typeof SmtpConfig>;
export type OutgoingMail = { to: string; subject: string; text: string; html: string };

export async function sendMail(config: SmtpConfig, mail: OutgoingMail): Promise<void> {
  const { SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASSWORD, SMTP_FROM } = config;
  // Resolve through the OS resolver (like every other client here, honouring /etc/hosts);
  // nodemailer's own DNS lookup skips it. TLS still verifies the configured host name.
  const { address } = await lookup(SMTP_HOST, { order: "ipv4first" });
  // The SMTP transport opens one connection per message, so a transport per send costs nothing.
  const transport = createTransport({
    host: address,
    port: SMTP_PORT,
    secure: SMTP_SECURE,
    tls: { servername: SMTP_HOST },
    ...(SMTP_USER ? { auth: { user: SMTP_USER, pass: SMTP_PASSWORD ?? "" } } : {}),
  });
  try {
    await transport.sendMail({ from: SMTP_FROM, ...mail });
  } finally {
    transport.close();
  }
}
export * from "./comment-mail";
export * from "./html";
export * from "./delivery";
