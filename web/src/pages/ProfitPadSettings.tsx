import { SettingsPage, SettingsSection } from '../components/settings';
import { UpdateSection } from '../components/UpdateSection';
import { useApp } from '../lib/app-context';
import { useSandbox } from '../lib/sandbox';

// Settings > ProfitPad: who makes the CRM and why it exists. The wording follows
// the ProfitPad CRM v5 landing page (profitpad-crm-v5 on the live CRM); keep the
// two in step, and apart from the people, say nothing here that the landing page
// does not. No prices: installed CRMs would keep showing old ones.
const REASONS: { title: string; text: string }[] = [
  {
    title: 'You shape it by asking',
    text: 'Ask Claude, ChatGPT or Gemini for a new field, a report or a whole new screen, and it is built into the CRM.'
  },
  {
    title: 'It fits how your team sells',
    text: 'Managers see the reports they need, and reps see what matters first. The CRM changes to suit your team, not the other way around.'
  },
  {
    title: 'Everything a sales team runs on is in one place',
    text: 'Contacts and deals, email, calling and texting, quotes and invoices, booking pages, forms and automations all work from the same records.'
  },
  {
    title: 'It is yours',
    text: 'The code is public, and your data sits in a standard database on your own server or a private one we run for you. Export it or move it any time.'
  }
];

// The same list as Thanks in README.md, and in step with CREDITS.md.
const THANKS: { name: string; text: string }[] = [
  { name: 'Chris Becher', text: 'for leading the development and testing of ProfitPad’s technical builds' },
  { name: 'Matthew Parsons', text: 'for the Base44 app the Defense CRM package is modeled on' },
  { name: 'Vitaly Kan', text: 'for founding ProfitPad and providing insight on the AI tooling that the CRM needs' },
  { name: 'Matthew Becher', text: 'for being a beta tester and providing insight on many of the core features that the CRM would need' },
  { name: 'Claude', text: 'for building everything 💯' }
];

export function ProfitPadSettings() {
  const { me } = useApp();
  const sandbox = useSandbox();
  return (
    <SettingsPage
      title="ProfitPad"
      description="A full CRM, shaped by AI into exactly what your team needs. Free and open source, made by ProfitPad."
      className="profitpad-about"
    >
      {me.is_admin && me.user && !sandbox && <UpdateSection />}
      <SettingsSection title="Why we built it">
        <ul className="profitpad-about-list">
          {REASONS.map((r) => (
            <li key={r.title}>
              <strong>{r.title}</strong>
              <span>{r.text}</span>
            </li>
          ))}
        </ul>
      </SettingsSection>
      <SettingsSection title="Why it is free">
        <p>We don&rsquo;t think people will pay for software much longer. If we didn&rsquo;t give this away, someone else would.</p>
        <p>With AI, anyone can rebuild the core of their favourite tool in a weekend. We put far more than a weekend into this one, because we wanted a complete, fully working CRM, not a demo. Our goal is simple: a great CRM that people are happy to use, at no cost.</p>
        <p>The software is open source under the MIT license, with every feature included. Think of it like being given a free car: the car is yours, but you still need gas and insurance. You pay only to run it.</p>
      </SettingsSection>
      <SettingsSection title="How ProfitPad makes money">
        <p>What still needs a person is the setup and the upkeep. You can do both yourself, or have us help:</p>
        <ul className="profitpad-about-list">
          <li>
            <strong>Self-hosted</strong>
            <span>You run it on your own server and pay your providers directly. Nothing goes to us.</span>
          </li>
          <li>
            <strong>Hosted</strong>
            <span>We install it on your own private server and keep it running, for one monthly price.</span>
          </li>
          <li>
            <strong>Partnered</strong>
            <span>We learn how you sell, shape the CRM around it, move your data over and help your team get comfortable using it.</span>
          </li>
        </ul>
      </SettingsSection>
      <SettingsSection title="Thanks">
        <ul className="profitpad-about-thanks">
          {THANKS.map((p) => (
            <li key={p.name}>
              <strong>{p.name}</strong>, {p.text}
            </li>
          ))}
        </ul>
      </SettingsSection>
      <SettingsSection title="Tell us what should change">
        <p>We&rsquo;re open to feedback on the base CRM. The full source is on <a href="https://github.com/profitpad-inc/profitpad-crm" target="_blank" rel="noreferrer">GitHub</a>, and you can reach us at <a href="https://profitpad.com" target="_blank" rel="noreferrer">profitpad.com</a>.</p>
      </SettingsSection>
    </SettingsPage>
  );
}
