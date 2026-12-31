import { Injectable } from '@nestjs/common';
import type { Language } from '@jumlisha/shared';
import nodemailer from 'nodemailer';
import { fail } from '../common/errors.js';
import { settings } from '../settings.js';

export interface Message {
  subject: string;
  text: string;
}

/** One way of reaching a person: email now, SMS later. */
export interface Channel {
  send(to: string, message: Message): Promise<void>;
}

export interface OutboxMessage {
  to: string;
  subject: string;
  text: string;
  sentAt: string;
}

class EmailChannel implements Channel {
  private readonly transport;

  constructor(private readonly mail: { smtpUrl: string; from: string; local: boolean }) {
    this.transport = nodemailer.createTransport(mail.smtpUrl);
  }

  async send(to: string, message: Message): Promise<void> {
    await this.transport.sendMail({ from: this.mail.from, to, subject: message.subject, text: message.text });
  }
}

/** Where a contact is reached: an email address, or a phone. */
export const isEmail = (contact: string): boolean => contact.includes('@');

/**
 * Sends codes and invitation links. Email goes through SMTP_URL; SMS has no provider yet.
 *
 * In development and tests every message is written to the log and, with SMS_OUTBOX=1, kept for
 * GET /api/test/outbox. Real email then goes only to TEST_EMAIL. Anywhere else a message without
 * a channel is refused with server_fault, and no code or link is ever written to the log.
 */
@Injectable()
export class MessageSender {
  private readonly email: Channel | null = settings.mail ? new EmailChannel(settings.mail) : null;
  /** Room for an SMS provider, when Joseph chooses one. */
  private readonly sms: Channel | null = null;
  private readonly last = new Map<string, OutboxMessage>();

  async send(to: string, message: Message): Promise<void> {
    const kind = isEmail(to) ? 'email' : 'sms';
    if (settings.isDevelopment) {
      console.log(`[outbox] ${kind} to ${to}: ${message.subject}\n${message.text}`);
      if (settings.outbox) this.keep(to, message);
    }
    const channel = kind === 'email' ? this.email : this.sms;
    // Development and tests never write to anyone but the test address, except through a mail
    // server on this computer, which keeps everything.
    const local = kind === 'email' && settings.mail?.local === true;
    if (settings.isDevelopment && (!channel || (to !== settings.testEmail && !local))) return;
    if (!channel) {
      console.error(`A message to ${hideContact(to)} could not be sent: no ${kind} provider is set up.`);
      throw fail('server_fault');
    }
    try {
      await channel.send(to, message);
    } catch (error) {
      // The error names the server, never the message, so nothing secret reaches the log.
      console.error(`A message to ${hideContact(to)} could not be sent:`, (error as Error).message);
      throw fail('server_fault');
    }
  }

  lastTo(to: string): OutboxMessage | undefined {
    return this.last.get(to);
  }

  private keep(to: string, message: Message): void {
    // Only the newest one per contact.
    this.last.delete(to);
    this.last.set(to, { to, ...message, sentAt: new Date().toISOString() });
    if (this.last.size > 1000) this.last.delete(this.last.keys().next().value!);
  }
}

/** Partly hidden, for "We sent a code to jo•••@gmail.com". */
export function hideContact(contact: string): string {
  if (!isEmail(contact)) return `••• ${contact.slice(-3)}`;
  const at = contact.lastIndexOf('@');
  return `${contact.slice(0, Math.min(2, at))}•••${contact.slice(at)}`;
}

/** The wording of messages. The Kiswahili needs a native speaker's check. */
const TEXT = {
  en: {
    code: (code: string): Message => ({
      subject: `Your Jumlisha code: ${code}`,
      text: `Your Jumlisha code is ${code}.\n\nIt works for 10 minutes. Do not share it with anyone. If you did not ask for it, you can ignore this email.`,
    }),
    reset: (code: string): Message => ({
      subject: `Your Jumlisha code: ${code}`,
      text: `Someone asked to set a new Jumlisha password for this email. The code is ${code}.\n\nIt works for 10 minutes. Do not share it with anyone. If you did not ask for it, ignore this email: your password stays as it is.`,
    }),
    invitation: (business: string, link: string): Message => ({
      // The subject carries no text chosen by the sender, and never a link.
      subject: 'You are invited to Jumlisha',
      text: `"${business}" invites you to Jumlisha.\n\nOpen this link within 24 hours:\n${link}\n\nIf you do not know this business, you can ignore this email.`,
    }),
  },
  // Needs a native speaker's check.
  sw: {
    code: (code: string): Message => ({
      subject: `Namba yako ya Jumlisha: ${code}`,
      text: `Namba yako ya kuthibitisha ya Jumlisha ni ${code}.\n\nInatumika kwa dakika 10. Usimpe mtu yeyote. Kama hukuiomba, puuza barua pepe hii.`,
    }),
    reset: (code: string): Message => ({
      subject: `Namba yako ya Jumlisha: ${code}`,
      text: `Mtu ameomba kuweka nenosiri jipya la Jumlisha kwa barua pepe hii. Namba ni ${code}.\n\nInatumika kwa dakika 10. Usimpe mtu yeyote. Kama hukuiomba, puuza barua pepe hii: nenosiri lako halitabadilika.`,
    }),
    invitation: (business: string, link: string): Message => ({
      subject: 'Umealikwa kwenye Jumlisha',
      text: `"${business}" anakualika kwenye Jumlisha.\n\nFungua kiungo hiki ndani ya saa 24:\n${link}\n\nKama huifahamu biashara hii, puuza barua pepe hii.`,
    }),
  },
} satisfies Record<Language, unknown>;

export const messageText = (language: Language) => TEXT[language];
