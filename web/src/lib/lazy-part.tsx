import { Component, Suspense, use, type ComponentType, type ReactNode } from 'react';
import { Loading } from '../components/Loading';
import { confirmDialog } from '../components/confirm';
import { recoverFromUpdate, wasOnlyPreload } from './updated-app';

// A page or a part of one whose code downloads when it is first shown:
//   const FormBuilder = lazyPart(() => import('../components/FormBuilder').then((m) => m.FormBuilder));
// Until it is here the loading ring shows (or another fallback). Once it is,
// it draws at once like any other component, with no flash of the ring.
// dialog: for one that opens over the page, how to close it (the ring shows on
// the dialogs' own dim). preload() fetches it ahead of time; idle: true does that by itself when the
// browser has nothing else to do (preloadWhenIdle), for parts people open often.

export type LazyPart<P> = ((props: P) => ReactNode) & { preload: () => void };

interface Options<P> {
  fallback?: ReactNode | ((props: P) => ReactNode);
  dialog?: (props: P) => void;
  idle?: boolean;
}

export function lazyPart<P>(load: () => Promise<ComponentType<P>>, opts: Options<P> = {}): LazyPart<P> {
  let ready: ComponentType<P> | null = null;
  let loading: Promise<ComponentType<P>> | null = null;
  // drawn (someone is waiting for it), not only fetched ahead
  let wanted = false;
  const start = () => (loading ??= load().then((c) => (ready = c), (err: unknown) => {
    // nobody waited for it: tried again when it is shown
    if (!wanted) {
      loading = null;
      wasOnlyPreload(err);
    }
    throw new PartError(err);
  }));
  const reset = () => { if (!ready) loading = null; };
  const Inner = (props: P) => {
    if (!ready) wanted = true;
    const Part = (ready ?? use(start())) as ComponentType<P & object>;
    return <Part {...(props as P & object)} />;
  };
  const Lazy = ((props: P) => {
    const fallback = typeof opts.fallback === 'function' ? opts.fallback(props)
      : opts.fallback !== undefined ? opts.fallback
      : opts.dialog ? <div className="overlay part-loading"><Loading /></div> : <Loading />;
    return (
      <PartBoundary reset={reset} fallback={fallback} onClose={opts.dialog && (() => opts.dialog!(props))}>
        <Suspense fallback={fallback}><Inner {...(props as P & object)} /></Suspense>
      </PartBoundary>
    );
  }) as LazyPart<P>;
  Lazy.preload = () => { start().catch(() => undefined); };
  if (opts.idle) whenIdle.push(Lazy.preload);
  return Lazy;
}

class PartError extends Error {
  constructor(public reason: unknown) {
    super('part of the CRM did not load');
  }
}

// The file could not be fetched. After an update that is because it is gone:
// updated-app.ts loads the new version. Otherwise (no connection) it says so.
// Any other error goes on as if this were not here.
class PartBoundary extends Component<{ reset: () => void; fallback: ReactNode; onClose?: () => void; children: ReactNode }, { error: unknown; checking: boolean }> {
  state = { error: null as unknown, checking: false };
  static getDerivedStateFromError(error: unknown) {
    return { error, checking: error instanceof PartError };
  }
  componentDidCatch(error: unknown) {
    if (error instanceof PartError) void this.recover();
  }
  async recover() {
    if (await recoverFromUpdate()) return;
    if (!this.props.onClose) return this.setState({ checking: false });
    const again = await confirmDialog('Check your connection, then try again.', { title: 'This did not load', confirmLabel: 'Try again', cancelLabel: 'Close' });
    if (again) this.retry();
    else this.props.onClose?.();
  }
  retry = () => {
    this.props.reset();
    this.setState({ error: null, checking: false });
  };
  componentWillUnmount() {
    if (this.state.error) this.props.reset();
  }
  render() {
    const { error, checking } = this.state;
    if (!error) return this.props.children;
    if (!(error instanceof PartError)) throw error;
    if (checking) return this.props.fallback;
    return (
      <div className="error" role="alert">
        This part of the CRM did not load. Check your connection.{' '}
        <button type="button" className="btn small" onClick={this.retry}>Try again</button>
      </div>
    );
  }
}

// ---- ahead of time -------------------------------------------------------------

const whenIdle: (() => void)[] = [];
let started = false;

// Fetches these, then every idle part of the pages that have loaded, one each
// time the browser is idle. Not on a connection that is slow or saves data.
export function preloadWhenIdle(first: (() => void)[]): void {
  if (started) return;
  started = true;
  const line = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (line?.saveData || /(^|-)2g$/.test(line?.effectiveType ?? '')) return;
  whenIdle.unshift(...first);
  const idle = (run: () => void) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(run, { timeout: 5000 }) : window.setTimeout(run, 300));
  const next = () => {
    whenIdle.shift()?.();
    // a page that loads later may bring more
    if (whenIdle.length) idle(next);
    else window.setTimeout(() => idle(next), 3000);
  };
  window.setTimeout(() => idle(next), 1500);
}
