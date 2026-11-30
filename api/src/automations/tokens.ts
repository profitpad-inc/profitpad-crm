import { randomBytes } from 'node:crypto';
import type { Principal } from '../auth.js';

// A run calls the CRM API in this process (app.inject), never over the
// network. Each run gets a random token that lives only in this map, for the
// length of the run; authenticate() (auth.ts) turns it back into the run's
// principal. Tokens are never written down or sent anywhere.

export const AUTOMATION_HEADER = 'x-pcrm-automation-token';
const live = new Map<string, Principal>();

export function issueRunToken(p: Principal): string {
  const token = randomBytes(32).toString('base64url');
  live.set(token, p);
  return token;
}

export function revokeRunToken(token: string): void {
  live.delete(token);
}

export function principalForToken(token: string): Principal | null {
  return live.get(token) ?? null;
}
