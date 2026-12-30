import { Injectable } from '@nestjs/common';
import type { Language } from '@jumlisha/shared';

/** Sends one text message. A real provider comes when Joseph chooses one. */
export interface SmsSender {
  send(to: string, text: string): Promise<void>;
}
export const SMS_SENDER = Symbol('SmsSender');

export interface OutboxMessage {
  to: string;
  text: string;
  sentAt: string;
}

/**
 * Writes each message to the server log instead of sending it. With SMS_OUTBOX=1, tests can read
 * the last one back through GET /api/test/outbox. That address never exists in production.
 */
@Injectable()
export class OutboxSms implements SmsSender {
  private readonly last = new Map<string, OutboxMessage>();

  async send(to: string, text: string): Promise<void> {
    const message = { to, text, sentAt: new Date().toISOString() };
    console.log(`[sms outbox] to ${to}: ${text}`);
    if (process.env.SMS_OUTBOX === '1') {
      // Kept only for the test address, and only the newest one per contact.
      this.last.delete(to);
      this.last.set(to, message);
      if (this.last.size > 1000) this.last.delete(this.last.keys().next().value!);
    }
  }

  lastTo(to: string): OutboxMessage | undefined {
    return this.last.get(to);
  }
}

/** The wording of messages. Kiswahili needs a native speaker's check. */
const TEXT = {
  en: {
    code: (code: string) => `Jumlisha: your code is ${code}. It works for 10 minutes. Do not share it with anyone.`,
    invitation: (business: string, link: string) => `${business} invites you to Jumlisha. Open this within 24 hours: ${link}`,
  },
  sw: {
    code: (code: string) => `Jumlisha: namba yako ya kuthibitisha ni ${code}. Inatumika kwa dakika 10. Usimpe mtu yeyote.`,
    invitation: (business: string, link: string) => `${business} anakualika kwenye Jumlisha. Fungua kiungo hiki ndani ya saa 24: ${link}`,
  },
} satisfies Record<Language, unknown>;

export const smsText = (language: Language) => TEXT[language];
