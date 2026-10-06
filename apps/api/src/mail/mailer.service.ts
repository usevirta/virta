import { lookup } from "node:dns/promises";
import { Inject, Injectable } from "@nestjs/common";
import { createTransport } from "nodemailer";
import { CONFIG, type Config } from "../config/config";

export type OutgoingMail = { to: string; subject: string; text: string; html: string };

/** Sends transactional email over SMTP with a text and an HTML body. */
@Injectable()
export class MailerService {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  async send(mail: OutgoingMail): Promise<void> {
    const { SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASSWORD, SMTP_FROM } = this.config;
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
}
