import type { Answer, Sale } from './till-store';

const API = import.meta.env.VITE_API_URL ?? '';
/** Long enough for a server that has to wake up. Trying again is always safe. */
const PATIENCE_MS = 30_000;

export async function sendSale(sale: Sale): Promise<Answer> {
  try {
    const response = await fetch(`${API}/api/trial/sales`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(sale),
      signal: AbortSignal.timeout(PATIENCE_MS),
    });
    if (response.ok) {
      // A Wi-Fi sign-in page also answers 200. Only our server names the sale it saved.
      const body = (await response.json()) as { saved?: string };
      return body.saved === sale.id ? 'saved' : 'later';
    }
    return [400, 409, 422].includes(response.status) ? 'refused' : 'later';
  } catch {
    return 'later';
  }
}
