import { Injectable } from '@nestjs/common';
import type { Language } from '@jumlisha/shared';
import { fail } from '../common/errors.js';
import { settings } from '../settings.js';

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
 * Stands in until there is a provider. In development and tests it writes each message to the
 * log, and with SMS_OUTBOX=1 tests can read the last one back through GET /api/test/outbox.
 * Anywhere else it sends nothing, never logs a code or a link, and answers server_fault.
 */
@Injectable()
export class OutboxSms implements SmsSender {
  private readonly last = new Map<string, OutboxMessage>();

  async send(to: string, text: string): Promise<void> {
    if (!settings.logMessages) {
      console.error(`A message to ...${to.slice(-3)} could not be sent: no SMS provider is set up.`);
      throw fail('server_fault');
    }
    const message = { to, text, sentAt: new Date().toISOString() };
    console.log(`[sms outbox] to ${to}: ${text}`);
    if (settings.outbox) {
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
