// A readable label for who made a change, beside the raw actor (record
// history's changed_by): the user's, API key's or automation's name when it is
// known, else words for the CRM's own actors ("system:calculation" reads
// "Automatic (calculation)", as the record page already shows it).

const SYSTEM_WORDS: Record<string, string> = {
  migration: 'system update',
  automations: 'automation',
  calendar_sync: 'calendar sync',
  currency_rates: 'currency rates',
  document_template: 'document template',
  meeting_media: 'meeting recording',
  'mailbox-tracking': 'email tracking',
  mailbox: 'email sync',
  lists: 'list refresh',
  package: 'package install'
};

export function actorLabel(
  changedBy: string | null,
  names: { user?: string | null; apiKey?: string | null; automation?: string | null } = {}
): string {
  if (names.user) return names.user;
  if (names.apiKey) return names.apiKey;
  if (names.automation) return names.automation;
  if (!changedBy) return 'Unknown';
  if (changedBy === 'system') return 'Automatic';
  const system = /^system:(.+)$/.exec(changedBy);
  if (system) return `Automatic (${SYSTEM_WORDS[system[1]] ?? system[1].replace(/[-_]/g, ' ')})`;
  if (changedBy === 'public') return 'Customer (public page)';
  if (changedBy.startsWith('user:')) return 'Removed user';
  if (changedBy.startsWith('api:')) return 'API key (removed)';
  return changedBy;
}
