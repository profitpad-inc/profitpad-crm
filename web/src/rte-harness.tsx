// TEMPORARY test harness for the Tiptap 3 upgrade; delete after checking
import { createRoot } from 'react-dom/client';
import { useRef, useState } from 'react';
import { RichTextEditor, type RichTextHandle } from './components/RichTextEditor';
import './styles.css';

const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith('/v1/snippets')) return new Response(JSON.stringify({ results: [{ id: 's1', shortcut: 'thanks', name: 'Thanks', body: 'Thanks for your time,\nChris', shared: true }, { id: 's2', shortcut: 'intro', name: 'Intro', body: 'Hi there', shared: true }] }), { headers: { 'content-type': 'application/json' } });
  if (url.includes('/v1/snippets/') && url.endsWith('/render')) return new Response(JSON.stringify({ text: 'Thanks for your time,\nChris' }), { headers: { 'content-type': 'application/json' } });
  return realFetch(input, init);
};

function App() {
  const ref = useRef<RichTextHandle>(null);
  const [out, setOut] = useState({ html: '', empty: true, count: 0 });
  return (
    <div style={{ maxWidth: 640, margin: 40 }}>
      <RichTextEditor ref={ref} value="" placeholder="Write your email…" ariaLabel="Email body" record={null}
        onChange={(html, empty) => setOut((o) => ({ html, empty, count: o.count + 1 }))} />
      <button id="set" onClick={() => ref.current?.setHTML('<p>Template <strong>body</strong></p>')}>setHTML</button>
      <pre id="out">{JSON.stringify(out)}</pre>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
