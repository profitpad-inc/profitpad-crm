import { pool } from '../db.js';
import type { Principal } from '../auth.js';
import { createAutomation } from './store.js';

// The built-in examples (docs/automations.md): added once to every CRM, in the
// folder Examples, as unpublished drafts that are off. They show what
// automations look like and are a starting point to copy; none of them runs
// until someone publishes it and turns it on.

const SYSTEM: Principal = {
  keyId: null, name: 'automations', scopes: new Set(['read', 'write', 'schema', 'admin']), userId: null, actor: 'system:automations', permissions: null
};

const EXAMPLES = [
  {
    name: 'Example: proposal task for qualified deals',
    key: 'example-qualified-deal-task',
    description: 'When a deal moves to the qualified stage, creates a task for its owner to write a proposal, due in two days.',
    config: {
      triggers: [{ type: 'record', object: 'deals', events: ['updated'], properties: ['stage'], filter_groups: [{ filters: [{ property: 'stage', operator: 'eq', value: 'qualified' }] }] }],
      enrollment: { reenroll: 'rematch' },
      scopes: ['deals:read', 'tasks:create']
    },
    source: `import { step, api } from '@pcrm/automation';

export default async function run(ctx) {
  const deal = ctx.record;
  const owner = deal.properties.owner;
  if (!owner) return { skipped: 'the deal has no owner' };
  return step('Create proposal task', () => api.post('/v1/objects/tasks', {
    properties: {
      name: 'Write a proposal for ' + deal.properties.name,
      owner,
      due_at: new Date(Date.now() + 2 * 864e5).toISOString()
    },
    associations: [{ object: 'deals', id: deal.id }]
  }), { keep: (task) => ({ task_id: task.id }) });
}
`,
    handoff: `# Example: proposal task for qualified deals

## Why
Once a deal is qualified, the next step is a proposal, and it is easy for that to wait while the owner works other deals. This gives the owner a task the moment the deal qualifies, so no qualified deal sits without one.

## Triggers
- A deal is updated and its stage changed, and the stage is now qualified (the stage's internal value; check it in Settings > Properties).
- Enrollment: rematch. A deal runs through once each time it becomes qualified; moving it out of qualified and back in creates another task.

## What it does
1. If the deal has no owner, it stops (no task).
2. Otherwise it creates a task "Write a proposal for <deal name>", owned by the deal's owner, due two days from now, associated with the deal. The task's id is kept in the run history.

## Reads and writes
- Reads: the deal (name, owner).
- Writes: one task (name, owner, due date) associated with the deal.
- Scopes: deals:read, tasks:create. No connections or outside services.

## Edge cases
- Deals without an owner get no task and nobody is told. Give them an owner first, or add a notify() step if someone should hear about it.
- The task is created even if the owner already has a proposal task for this deal.
- The two-day due date counts weekends.

## Change log
- Built-in example, added as a draft that is off.`
  },
  {
    name: 'Example: research new companies',
    key: 'example-company-research',
    description: 'When a company is created, looks it up on the web with AI and fills in annual revenue and number of employees.',
    config: {
      triggers: [{ type: 'record', object: 'companies', events: ['created'] }],
      scopes: ['companies:read', 'companies:update', 'ai']
    },
    source: `import { step, ai, api } from '@pcrm/automation';

export default async function run(ctx) {
  const c = ctx.record.properties;
  const found = await step('Research the company', () => ai(
    'Find the annual revenue (US dollars) and number of employees of the company "' + c.name + '"' +
      (c.domain ? ' (website ' + c.domain + ')' : '') + '. Use null for anything you cannot find with confidence.',
    {
      model: 'claude-sonnet-5-5',
      web_search: { max_uses: 5 },
      schema: {
        type: 'object', additionalProperties: false, required: ['annual_revenue', 'employees', 'summary'],
        properties: {
          annual_revenue: { type: ['number', 'null'] },
          employees: { type: ['integer', 'null'] },
          summary: { type: 'string', description: 'One or two sentences on what the company does' }
        }
      }
    }
  ), { keep: (r) => ({ data: r.data, cost_usd: r.cost_usd }) });

  const filled = await step('Fill in what was found', async () => {
    // the research takes a while: look again at what is still empty
    const path = '/v1/objects/companies/' + ctx.record.id;
    const now = (await api.get(path)).properties;
    const props = {};
    if (found.data.annual_revenue !== null && now.annual_revenue == null) props.annual_revenue = found.data.annual_revenue;
    if (found.data.employees !== null && now.employee_count == null) props.employee_count = found.data.employees;
    if (Object.keys(props).length) await api.patch(path, { properties: props });
    return Object.keys(props);
  });
  return { filled, summary: found.data.summary };
}
`,
    handoff: `# Example: research new companies

## Why
New companies usually arrive with just a name and a website. Annual revenue and headcount help size and route them, and looking them up by hand is slow, so this fills them in from public information.

## Triggers
- A company is created (any company, by anyone or anything).
- No enrollment rule: each company runs through once, when it is created.

## What it does
1. Asks Claude Sonnet 5.5, with web search (at most 5 searches), for the company's annual revenue, number of employees and a one or two sentence summary, using its name and website.
2. Fills in annual revenue and number of employees, only where they are still empty after the research (it reads the company again) and the AI found a value. If neither applies, nothing is written.
3. Returns the summary in the run's output (not stored on the company).

## Reads and writes
- Reads: the company (name, domain, annual revenue, number of employees).
- Writes: annual_revenue and employee_count on the company, only when they were empty.
- Scopes: companies:read, companies:update, ai. Outside services: Anthropic, through the AI key picked in Settings > Automations. Costs a few cents per company.

## Edge cases
- Anything the AI is not confident about stays empty.
- Values someone typed in, also during the research, are not overwritten.
- Companies with common names may be confused with another company; the summary in the run history helps check.
- If the AI key is missing or the monthly AI cap is reached, the run fails and nothing is written.

## Change log
- Built-in example, added as a draft that is off.`
  },
  {
    name: 'Example: RFP emails to contacts',
    key: 'example-rfp-emails',
    description: 'For each RFP email forwarded to an inbound webhook, finds or creates the sender as a contact and adds a note with the RFP details.',
    config: {
      triggers: [{ type: 'webhook', source: 'rfp-inbox' }],
      scopes: ['webhook_source:rfp-inbox', 'contacts:read', 'contacts:create', 'notes:create', 'ai']
    },
    source: `import { step, ai, api } from '@pcrm/automation';

// ctx.input.body: the forwarded email, e.g. {from, subject, text}
export default async function run(ctx) {
  const email = ctx.input.body;
  const rfp = await step('Read the RFP', () => ai(
    'This email is a request for proposal. Pull out the sender and the RFP details.\\n\\nFrom: ' + email.from +
      '\\nSubject: ' + email.subject + '\\n\\n' + String(email.text || '').slice(0, 50000),
    {
      model: 'claude-haiku-5-5',
      schema: {
        type: 'object', additionalProperties: false,
        required: ['email', 'first_name', 'last_name', 'company', 'due_date', 'summary'],
        properties: {
          email: { type: 'string' }, first_name: { type: ['string', 'null'] }, last_name: { type: ['string', 'null'] },
          company: { type: ['string', 'null'] }, due_date: { type: ['string', 'null'] }, summary: { type: 'string' }
        }
      }
    }
  ), { keep: (r) => ({ email: r.data.email, company: r.data.company }) });

  const d = rfp.data;
  const found = await api.post('/v1/objects/contacts/search', {
    filter_groups: [{ filters: [{ property: 'email', operator: 'eq', value: d.email }] }], limit: 1
  });
  let contactId = found.results[0]?.id;
  if (!contactId) {
    const created = await step('Create the contact', () => api.post('/v1/objects/contacts', {
      properties: { email: d.email, first_name: d.first_name, last_name: d.last_name }
    }), { keep: (c) => ({ contact_id: c.id }) });
    contactId = created.id;
  }
  await step('Add the RFP note', () => api.post('/v1/objects/notes', {
    properties: {
      name: 'RFP: ' + email.subject,
      body: d.summary + (d.company ? '\\n\\nCompany: ' + d.company : '') + (d.due_date ? '\\nDue: ' + d.due_date : '')
    },
    associations: [{ object: 'contacts', id: contactId }]
  }));
  return { contact_id: contactId };
}
`,
    handoff: `# Example: RFP emails to contacts

## Why
Requests for proposal arrive by email and need to be in the CRM, with who sent them and what they ask for, before anyone can follow up. This turns each one into a contact and a note without retyping it.

## Triggers
- A call to the inbound webhook source rfp-inbox (Settings > Inbound webhooks). Your mail system forwards each RFP email there as JSON: {from, subject, text}.
- No enrollment rule: every call is one run. Email triggers that read a mailbox directly are not available yet.

## What it does
1. Asks Claude Haiku 5.5 to pull out the sender's email, first and last name, company, due date and a summary of the request.
2. Looks for a contact with that email address.
3. If there is none, creates one with the email, first name and last name.
4. Adds a note "RFP: <subject>" to the contact, holding the summary, the company and the due date.

## Reads and writes
- Reads: the forwarded email; contacts, by email address.
- Writes: a contact when none has the address; one note associated with the contact.
- Scopes: webhook_source:rfp-inbox, contacts:read, contacts:create, notes:create, ai. Outside services: Anthropic, through the AI key picked in Settings > Automations.

## Edge cases
- If the email was forwarded from a person rather than the original sender, the AI may pick the forwarder; check the first few runs.
- The same email sent twice creates two notes.
- Only the first 50,000 characters of the email are read; attachments are not.
- Test the contact search on a real address first: contacts can hold several email addresses.

## Change log
- Built-in example, added as a draft that is off.`
  }
];

export async function ensureExamples(log: { error: (o: unknown, m: string) => void }): Promise<void> {
  const { rows } = await pool.query('select examples_added from auth.automation_settings');
  if (!rows[0] || rows[0].examples_added) return;
  // claim it first, so two API processes do not both add them
  const { rowCount } = await pool.query('update auth.automation_settings set examples_added = true where not examples_added');
  if (!rowCount) return;
  for (const ex of EXAMPLES) {
    try {
      const { rows: taken } = await pool.query('select 1 from crm.pc_0065 where lower(key) = $1', [ex.key]);
      if (taken.length) continue;
      await createAutomation(SYSTEM, { ...ex, folder: 'Examples' });
    } catch (err) {
      log.error(err, `could not add the example automation ${ex.key}`);
    }
  }
}
