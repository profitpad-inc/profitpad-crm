import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { BACK_TRAIL, useTrail } from '../lib/trail';
import { useApp } from '../lib/app-context';

const RECORD_PAGE = /^\/objects\/([^/]+)\/[^/]+$/;
// a short name (Pipeline) is never squeezed to a few letters by a long one beside it
const crumbClass = (label: string) => (label.length <= 14 ? 'crumb short' : 'crumb');

// The bar above every page that says where you are and how you got there:
// the menu section, then each page on the trail (links back), then this page
// (Contacts > Jane Doe > Acme deal > Participation 37).
// A page opened straight from a link has no trail yet, so there the bar falls
// back to the page's place in the app: a record sits under its object's table
// (Contacts > Jane Doe; see TrailValue.place in lib/trail.tsx).
// Hidden when there is nothing to say (one page that is not inside a section).
// On phones there is no room to repeat the page's own name above its title, so
// the bar holds only the way back: the pages before this one, behind a back
// chevron. A record already has a back link to the page before it, so there
// the bar shows only once the trail is longer than that. Records on it go by
// their object's name (Pipeline > Deal > Contact), not their own long names.
export function Crumbs({ mobile }: { mobile: boolean }) {
  const { crumbs: trail, section: trailSection, place } = useTrail();
  const { objectByName } = useApp();
  // the pages clicked through, when there are any; otherwise the page's place
  const walked = trail.length > 1;
  const crumbs = walked ? trail : place.crumbs;
  const section = walked ? trailSection : place.section;
  const phoneLabel = (c: { key: string; label: string }) => {
    const object = walked ? RECORD_PAGE.exec(c.key)?.[1] : undefined;
    return object ? objectByName.get(object)?.label_singular ?? c.label : c.label;
  };
  const current = crumbs[crumbs.length - 1];
  const before = crumbs.slice(0, -1);
  if (mobile) {
    if (before.length === 0 || (before.length === 1 && RECORD_PAGE.test(current.key))) return null;
    return (
      <nav className="crumbs phone" aria-label="The pages you came through">
        <ChevronLeft size={16} aria-hidden />
        {before.map((c, i) => (
          <Fragment key={c.key}>
            {i > 0 && <ChevronRight size={14} aria-hidden />}
            <Link to={c.to} state={BACK_TRAIL} className={crumbClass(phoneLabel(c))} title={c.label}>{phoneLabel(c)}</Link>
          </Fragment>
        ))}
      </nav>
    );
  }
  if (before.length === 0 && !section) return null;
  return (
    <nav className="crumbs" aria-label="You are here">
      {section && (
        <>
          <span className="crumb-section">{section}</span>
          <ChevronRight size={14} aria-hidden />
        </>
      )}
      {before.map((c) => (
        <Fragment key={c.key}>
          <Link to={c.to} state={BACK_TRAIL} className={crumbClass(c.label)}>{c.label}</Link>
          <ChevronRight size={14} aria-hidden />
        </Fragment>
      ))}
      <span className="crumb current" aria-current="page">{current.label}</span>
    </nav>
  );
}
