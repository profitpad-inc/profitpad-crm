import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { useTrail } from '../lib/trail';

// The bar above every page that says where you are and how you got there:
// the menu section, then each page on the trail (links back), then this page.
// Hidden when there is nothing to say (one page that is not inside a section).
// On phones it shows only once there is a page to go back to.
export function Crumbs({ mobile }: { mobile: boolean }) {
  const { crumbs, section } = useTrail();
  if (crumbs.length < 2 && (mobile || !section)) return null;
  const current = crumbs[crumbs.length - 1];
  return (
    <nav className="crumbs" aria-label="You are here">
      {section && !mobile && (
        <>
          <span className="crumb-section">{section}</span>
          <ChevronRight size={14} aria-hidden />
        </>
      )}
      {crumbs.slice(0, -1).map((c) => (
        <Fragment key={c.key}>
          <Link to={c.to} className="crumb">{c.label}</Link>
          <ChevronRight size={14} aria-hidden />
        </Fragment>
      ))}
      <span className="crumb current" aria-current="page">{current.label}</span>
    </nav>
  );
}
