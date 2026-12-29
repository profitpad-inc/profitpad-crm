// Who the AI acts for, in one line: so "me" and "my" need no question and no
// guess. In the server instructions, and at the top of the guides' overviews
// for apps that do not show the instructions to their AI.
import type { Principal } from './auth.js';
import { pool } from './db.js';
import { userName } from './mailbox/senders.js';

export const actsForLine = (userId: string | null, name: string | null): string | null =>
  userId && name ? `You act for ${name} (user id ${userId}): "me", "my" and "I" mean this user. Never ask who they are.` : null;

export async function actsFor(p: Principal): Promise<string | null> {
  if (!p.userId) return null;
  return (await userName(pool, p.userId).catch(() => null))?.name ?? null;
}

export async function withActsFor(p: Principal, text: string): Promise<string> {
  const line = actsForLine(p.userId, await actsFor(p));
  return line ? `${line}\n\n${text}` : text;
}
