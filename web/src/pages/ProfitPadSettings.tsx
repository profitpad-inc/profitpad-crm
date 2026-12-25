import { SettingsPage, SettingsSection } from '../components/settings';
import { UpdateSection } from '../components/UpdateSection';
import { useApp } from '../lib/app-context';
import { useSandbox } from '../lib/sandbox';

// Settings > ProfitPad: who makes the CRM and why it exists. The wording follows
// the ProfitPad CRM landing page (scripts/landing-pages/profitpad-crm.html); keep
// the two in step, and say nothing here that the landing page does not.
const PROBLEMS: { problem: string; answer: string }[] = [
  {
    problem: 'Reporting needs a sync job and a second database.',
    answer: 'The CRM is the database. Every property is one real, typed Postgres column, and reporting gets its own read-only schema.'
  },
  {
    problem: 'Every new field or object is an afternoon of clicking.',
    answer: 'Ask an AI assistant. New objects, properties, calculations and permissions go through rules the database itself enforces.'
  },
  {
    problem: 'Associated records are hard to query and easy to duplicate.',
    answer: 'One association table, each association stored once, with labels. Merges and deletes are explicit.'
  },
  {
    problem: 'The data lives on someone else’s platform.',
    answer: 'Run it on your own Linux server from published images. The code is MIT licensed and public.'
  }
];

export function ProfitPadSettings() {
  const { me } = useApp();
  const sandbox = useSandbox();
  return (
    <SettingsPage
      title="ProfitPad"
      description="ProfitPad builds CRM setups, integrations and reporting for owner-led teams. This CRM fixes the problems we kept working around."
      className="profitpad-about"
    >
      {me.is_admin && me.user && !sandbox && <UpdateSection />}
      <SettingsSection title="Why we built it">
        <ul className="profitpad-about-list">
          {PROBLEMS.map((p) => (
            <li key={p.problem}>
              <strong>{p.problem}</strong>
              <span>{p.answer}</span>
            </li>
          ))}
        </ul>
      </SettingsSection>
      <SettingsSection title="Why it is free">
        <p>We don&rsquo;t think people will pay for software much longer. With AI, anyone can rebuild the core of their favourite tool in a weekend. We put far more than a weekend into this project, because we wanted a complete, fully working CRM, not a demo.</p>
        <p>So we&rsquo;re giving it away. Our goal is simple: a great CRM that people are happy to use, at no cost. There is no licence, no per-seat fee and no paid tier: every feature is in the free version, because there is no other version.</p>
      </SettingsSection>
      <SettingsSection title="How ProfitPad makes money">
        <p>Only if you hire us to set it up. Knowing which reports managers need, what reps should see first, and how marketing and admins should work takes real conversations with your team. That is the part worth paying for, and it&rsquo;s the only part we charge for.</p>
      </SettingsSection>
      <SettingsSection title="Tell us what should change">
        <p>We&rsquo;re open to feedback on the base CRM. The full source is on <a href="https://github.com/profitpad-inc/profitpad-crm" target="_blank" rel="noreferrer">GitHub</a>, and you can reach us at <a href="https://profitpad.com" target="_blank" rel="noreferrer">profitpad.com</a>.</p>
      </SettingsSection>
    </SettingsPage>
  );
}
