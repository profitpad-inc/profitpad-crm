import type { Registry } from '../registry.js';
import { requireNotSandbox, SANDBOX_MODE } from '../sandbox-mode.js';
import { namesIn } from './compile.js';
import { parseScope } from './model.js';

// What an automation may not do in the public sandbox CRM (sandbox-mode.ts;
// not sandbox.ts here, which is where every automation's code runs): send
// texts, or email anyone but CRM users. notify() only ever reaches CRM users,
// so it stays. sendEmail() can write to anyone, so it is refused as a whole.
//
// Checked when a draft is saved, published or turned on, so it is refused
// while it is being made. Code can hide what it calls, so the calls themselves
// are refused too: runtime.ts, and requireNotSandboxAutomation in sms/send.ts
// and signing.ts. Does nothing outside sandbox mode.
export function checkSandboxAutomation(reg: Registry, source: string | null, scopes: string[]): void {
  if (!SANDBOX_MODE) return;
  const names = namesIn(source ?? '');
  const parsed = scopes.map(parseScope);
  const texts = parsed.some((s) => s.kind === 'object' && s.action === 'create' && reg.byKey.get(s.object)?.api_name === 'sms_messages');
  if (texts || names.has('sendText') || /\bapi\.post\([^;]*?\/sms['"`]/.test(source ?? '')) requireNotSandbox('automation_texts');
  if (parsed.some((s) => s.kind === 'mailbox_send') || names.has('sendEmail')
    || /\bapi\.post\(\s*['"`]\/v1\/signing\/requests/.test(source ?? '')) requireNotSandbox('automation_emails');
}
