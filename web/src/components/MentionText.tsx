import { Link } from 'react-router-dom';
import { MENTION_TOKEN } from '../lib/text-complete';
import { inline } from './Markdown';

// Text with @[Name](<user id>) tokens (notes, comments): each token shows as a
// highlighted @Name linking to the user. The rest keeps its line breaks (the
// caller's white-space) and reads its simple inline Markdown as Markdown.tsx
// does: **bold**, *italic*, `code`, ~~strike~~, [links](url) and bare web
// addresses (never raw HTML). A click on a link opens it without also opening
// or editing the item around it.
export function MentionText({ text }: { text: string }) {
  const parts: (string | { name: string; id: string })[] = [];
  let last = 0;
  for (const m of text.matchAll(MENTION_TOKEN)) {
    if (m.index! > last) parts.push(text.slice(last, m.index));
    parts.push({ name: m[1], id: m[2] });
    last = m.index! + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return (
    <>
      {parts.map((p, i) => typeof p === 'string'
        ? (
          <span key={i} onClick={(e) => { if ((e.target as HTMLElement).closest('a')) e.stopPropagation(); }}>
            {inline(p, `m${i}`)}
          </span>
        )
        : <Link key={i} to={`/objects/users/${p.id}`} className="mention" onClick={(e) => e.stopPropagation()}>@{p.name}</Link>)}
    </>
  );
}
