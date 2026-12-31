/**
 * The business details printed on the slip (phase 5, decision 8): name, phone, address, TIN and the
 * footer, from GET /api/business, kept on the device per business so a slip made without internet
 * has them too. Everyone in the business may read them. Chosen with the sale store (chooseSaleStore).
 */
import type { BusinessDetails } from '@jumlisha/shared';
import { ask } from './server';

const KEY = (businessId: string) => `jumlisha.business.${businessId}`;

let chosen: string | null = null;
let details: BusinessDetails | null = null;

function read(businessId: string): BusinessDetails | null {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY(businessId)) ?? 'null') as BusinessDetails | null;
    return kept && typeof kept.name === 'string' ? kept : null;
  } catch {
    return null;
  }
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.slice(0, 200) : null);

/** Asks our server again, for example after the owner changed them in Settings. Quietly does nothing offline. */
export async function refreshBusinessDetails(): Promise<BusinessDetails | null> {
  const businessId = chosen;
  if (!businessId) return null;
  const answer = await ask('GET', '/business', undefined, 8_000);
  if (!answer.answered || answer.status !== 200 || chosen !== businessId) return details;
  const body = answer.body as Partial<BusinessDetails> | undefined;
  if (!body || typeof body.name !== 'string') return details;
  details = {
    name: body.name.slice(0, 200), phone: text(body.phone), address: text(body.address), taxNumber: text(body.taxNumber), slipFooter: text(body.slipFooter),
  };
  try {
    localStorage.setItem(KEY(businessId), JSON.stringify(details));
  } catch {
    // Kept for this visit only.
  }
  return details;
}

/** Chooses the business whose details are used; null for none. Idempotent. */
export function chooseBusinessDetails(businessId: string | null): void {
  if (chosen === businessId) return;
  chosen = businessId;
  details = businessId ? read(businessId) : null;
  if (businessId) void refreshBusinessDetails().catch(() => undefined);
}

/** The details of the chosen business as last heard from our server, or null before that. */
export function businessDetailsOnDevice(): BusinessDetails | null {
  return details;
}
