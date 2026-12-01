import { useEffect } from 'react';
import { useApp } from '../lib/app-context';
import { applyStrictContentPolicy } from '../lib/strict-csp';

// In Strict mode, images load only from the CRM and the allowed domains
// (lib/strict-csp.ts). Draws nothing.
export function StrictContentPolicy() {
  const { me } = useApp();
  const strict = !!me.security?.strict_mode;
  const sources = me.security?.image_sources;
  useEffect(() => {
    if (strict) applyStrictContentPolicy(sources ?? []);
  }, [strict, sources]);
  return null;
}
