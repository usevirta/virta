import { Inject, Injectable } from "@nestjs/common";
import { sendMail, type OutgoingMail } from "@virta/schema/mail";
import { CONFIG, type Config } from "../config/config";
export type { OutgoingMail } from "@virta/schema/mail";
@Injectable()
export class MailerService {
  constructor(@Inject(CONFIG) private readonly config: Config) {}
  send(mail: OutgoingMail) {
    return sendMail(this.config, mail);
  }
}
