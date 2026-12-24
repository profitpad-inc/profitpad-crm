import { summaryConnection } from '../automations/connections.js';
import { scanSettings } from '../card-scan.js';

// Whose key call summaries use: a connection's when there is one, else the
// Claude key the card scanner has of its own (Settings > Card scanner).
export type SummaryKey =
  | { from: 'connection'; type: 'anthropic' | 'gemini'; name: string }
  | { from: 'card_scanner'; type: 'anthropic'; key: string };

export async function summaryKey(): Promise<SummaryKey | null> {
  const c = await summaryConnection();
  if (c) return { from: 'connection', ...c };
  const { key } = await scanSettings();
  return key ? { from: 'card_scanner', type: 'anthropic', key } : null;
}
