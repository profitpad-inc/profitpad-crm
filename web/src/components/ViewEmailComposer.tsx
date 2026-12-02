import { useEffect, useRef, useState } from 'react';
import { api, type CrmRecord } from '../lib/api';
import { displayName } from '../lib/display';
import { entriesOf } from '../lib/multi-values';
import { fileInfo } from '../lib/files';
import { EmailComposer, type Attachable, type ComposeStart, type Recipient } from './EmailComposer';
import { Modal } from './ui';
import { Loading } from './Loading';
import { confirmDialog } from './confirm';

// The record page's email composer, opened by a custom view (kit
// composeEmail): the email is saved on the record, the record's contacts are
// suggested and its files offered, and the view's subject, body and files
// are filled in. Nothing is sent until the viewer presses Send.

export interface ViewEmailRequest {
  object: string;
  id: string;
  label: string;
  to: string[];
  subject: string;
  html: string;
  files: string[];
}

interface Loaded { recipients: Recipient[]; attachable: Attachable[]; start: ComposeStart; prefill: string[] }

const addressesOf = (r: CrmRecord): Recipient[] => {
  const name = displayName(r.properties, r.id) || null;
  return entriesOf(r.properties.email).map((e) => ({ email: e.value.trim().toLowerCase(), name }));
};

export function ViewEmailComposer({ request, onDone }: { request: ViewEmailRequest; onDone: (sent: boolean) => void }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dirty = useRef(false);

  useEffect(() => {
    let live = true;
    const { object, id } = request;
    const base = `/v1/objects/${encodeURIComponent(object)}/${encodeURIComponent(id)}`;
    (async () => {
      const [self, contacts, files, attached] = await Promise.all([
        object === 'contacts' ? api<CrmRecord>('GET', `${base}?properties=first_name,last_name,email`) : Promise.resolve(null),
        api<{ results: { record: CrmRecord }[] }>('GET', `${base}/associated/contacts?properties=first_name,last_name,email&limit=100`).catch(() => ({ results: [] })),
        api<{ results: { record: CrmRecord }[] }>('GET', `${base}/associated/files?properties=name,size_bytes&limit=100`).catch(() => ({ results: [] })),
        request.files.length ? fileInfo(request.files) : Promise.resolve([])
      ]);
      const recipients = [...(self ? addressesOf(self) : []), ...contacts.results.flatMap((r) => addressesOf(r.record))]
        .filter((c, i, all) => all.findIndex((x) => x.email === c.email) === i);
      const attachable: Attachable[] = files.results.map((r) => ({
        id: r.record.id, name: displayName(r.record.properties, r.record.id), size_bytes: typeof r.record.properties.size_bytes === 'number' ? r.record.properties.size_bytes : null
      }));
      const prefill = request.to.length ? request.to : self ? addressesOf(self).slice(0, 1).map((r) => r.email) : [];
      const start: ComposeStart = {
        subject: request.subject,
        html: request.html,
        files: attached.map((f) => ({ id: f.id, name: f.name ?? 'file', size: f.size_bytes }))
      };
      if (live) setLoaded({ recipients, attachable, start, prefill });
    })().catch((e: Error) => live && setError(e.message));
    return () => { live = false; };
  }, [request]);

  const close = async () => {
    if (dirty.current && !(await confirmDialog('The email has not been sent.', { title: 'Discard this email?', confirmLabel: 'Discard', danger: true }))) return;
    onDone(false);
  };

  return (
    <Modal title={`Email from ${request.label}`} onClose={() => void close()} wide className="view-email-modal">
      {error ? <p className="error" style={{ margin: 0 }}>{error}</p>
        : !loaded ? <Loading label="Opening the email…" />
        : (
          <EmailComposer page={{ object: request.object, id: request.id }} pageLabel={request.label} focusKey={0}
            recipients={loaded.recipients} prefill={loaded.prefill} attachable={loaded.attachable} start={loaded.start}
            onDirty={(d) => { dirty.current = d; }}
            onSent={async () => onDone(true)} onCancel={() => void close()} />
        )}
    </Modal>
  );
}
