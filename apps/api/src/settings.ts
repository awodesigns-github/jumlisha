/**
 * Settings read once at start. Anything unsafe needs NODE_ENV to say development or test out
 * loud: a deploy that sets nothing gets the safe choice, and a wrong combination refuses to start.
 */
const environment = process.env.NODE_ENV;
const isDevelopment = environment === 'development' || environment === 'test';

if (process.env.SMS_OUTBOX === '1' && !isDevelopment) {
  throw new Error('SMS_OUTBOX=1 lets anyone read sign-in codes. It needs NODE_ENV=development or test.');
}
if (process.env.INSECURE_COOKIE === '1' && !isDevelopment) {
  throw new Error('INSECURE_COOKIE=1 is for local http only. It needs NODE_ENV=development or test.');
}

function appUrl(): string {
  const value = process.env.APP_URL;
  if (!value) {
    if (!isDevelopment) throw new Error('Set APP_URL, the address of the app, for invitation links.');
    return 'http://localhost:3301';
  }
  const url = new URL(value);
  if (!isDevelopment && url.protocol !== 'https:') throw new Error('APP_URL must start with https://');
  return url.origin;
}

/** The email server. Production may run without one, and then refuses to send. */
function mail(): { smtpUrl: string; from: string } | null {
  const smtpUrl = process.env.SMTP_URL;
  if (!smtpUrl) return null;
  const from = process.env.MAIL_FROM;
  if (!from) throw new Error('Set MAIL_FROM, the sender of emails, together with SMTP_URL.');
  return { smtpUrl, from };
}

export const settings = {
  /** GET /api/test/outbox exists, so tests can read codes and links back. */
  outbox: process.env.SMS_OUTBOX === '1',
  /** The session cookie needs https, unless local development turns it off. */
  secureCookie: process.env.INSECURE_COOKIE !== '1',
  /** Codes and links may be written to the log. Never outside development and tests. */
  logMessages: isDevelopment,
  appUrl: appUrl(),
  mail: mail(),
  /**
   * In development and tests, real email goes only to this address. Every other message stays in
   * the outbox, so a test never writes to a real person.
   */
  testEmail: isDevelopment ? (process.env.TEST_EMAIL?.trim().toLowerCase() || null) : null,
  isDevelopment,
} as const;
